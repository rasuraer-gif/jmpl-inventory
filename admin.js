// ============================================================
// admin.js — Admin Panel Module
// ============================================================
const AdminModule = (() => {
  const PERM_CATEGORIES = [
    {
      name: '🏭 Core Production & Departments',
      perms: [
        { key: 'master', label: 'Inventory Master' },
        { key: 'rm-master', label: 'RM Master (Raw Material Master)' },
        { key: 'suppliers', label: 'Suppliers & Subcontractors' },
        { key: 'raw-material', label: 'Raw Material (GRN Inward)' },
        { key: 'mould-tracking', label: 'Mould Tracking' },
        { key: 'production', label: 'Production / Moulding' },
        { key: 'cryogenic', label: 'Cryogenic' },
        { key: 'deflashing', label: 'Flash Removal (DE Flashing)' },
        { key: 'waiting-trimming', label: 'Waiting for Trimming' },
        { key: 'trimming', label: 'Trimming' },
        { key: 'post-curing', label: 'Post Curing' },
        { key: 'waiting-visual', label: 'Waiting for Visual inspection' },
        { key: 'visual', label: 'Visual Inspection' },
        { key: 'visual-loss-reprocess', label: 'Visual Loss to Reprocess' },
        { key: 'gauge', label: 'Gauge Inspection' },
        { key: 'quality', label: 'Quality Final (QC)' },
        { key: 'store', label: 'Store & Sales' }
      ]
    },
    {
      name: '🛠️ Planning & Operations Tools',
      perms: [
        { key: 'stock', label: 'Stock Upload' },
        { key: 'daily-analysis', label: 'Daily Feasibility' },
        { key: 'monthly-plan', label: 'Monthly Plan' },
        { key: 'prod-sched', label: 'Production Schedule' },
        { key: 'replenishment', label: 'Replenishment Planner' },
        { key: 'task-tracking', label: 'Task Tracking' },
        { key: 'stock-audit', label: 'Monthly Stock Taking & Audit' },
        { key: 'print-batch', label: 'Print Label' },
        { key: 'delivery-challan', label: 'Delivery Challan' },
        { key: 'ai-agent', label: 'AI Assistant' }
      ]
    },
    {
      name: '📊 Reports & Analytics',
      perms: [
        { key: 'report_inventory', label: 'Report: Inventory' },
        { key: 'report_store_stock', label: 'Report: Store Stock' },
        { key: 'report_sales', label: 'Report: Sales' },
        { key: 'report_production', label: 'Report: Production' },
        { key: 'report_cryogenic', label: 'Report: Cryo Loss' },
        { key: 'report_deflashing', label: 'Report: DE Flash Loss' },
        { key: 'report_trimming', label: 'Report: Trimming Loss' },
        { key: 'report_post_curing', label: 'Report: Post Curing Loss' },
        { key: 'report_waiting_visual', label: 'Report: Waiting for Visual' },
        { key: 'report_visual', label: 'Report: Visual Insp' },
        { key: 'report_gauge', label: 'Report: Gauge Insp' },
        { key: 'report_rejected', label: 'Report: Rejected Batches' },
        { key: 'report_recheck', label: 'Report: QF Recheck' },
        { key: 'report_reprocess', label: 'Report: Reprocessed Items' },
        { key: 'report_slob', label: 'Report: SLOB' },
        { key: 'report_aging', label: 'Report: Aging WIP' },
        { key: 'report_pending_batches', label: 'Report: Pending Batches' },
        { key: 'report_qty_gain', label: 'Report: Qty Gain' },
        { key: 'report_qty_loss', label: 'Report: Qty Loss' },
        { key: 'report_op_efficiency', label: 'Report: Op & Insp Efficiency' },
        { key: 'report_mould_lifecycle', label: 'Report: Mould Lifecycle' },
        { key: 'report_cycle_time', label: 'Report: Cycle Time & Bottlenecks' },
        { key: 'report_wip_valuation', label: 'Report: WIP Valuation' },
        { key: 'report_sub_vs_inhouse', label: 'Report: Subcontractor vs In-House' },
        { key: 'report_sub_pending', label: 'Report: Subcontractor Pending Batches' },
        { key: 'report_sub_performance', label: 'Report: Subcontractor & Vendor Scorecard' },
        { key: 'report_store_aging', label: 'Report: Store FIFO Aging' },
        { key: 'report_daily_summary', label: 'Report: Daily Production & Scrap' },
        { key: 'report_analytics', label: 'Report: Production & Quality Analytics' },
        { key: 'report_cryo_deflash_trim', label: 'Report: Cryo, De-Flash & Trim' },
        { key: 'report_process_leakage', label: 'Report: JMREF Process Leakage' },
        { key: 'report_rm_inventory', label: 'Report: RM Inventory & Stock' },
        { key: 'report_rm_sub_balance', label: 'Report: Subcontractor RM Balance' },
        { key: 'report_rm_consumption', label: 'Report: RM Consumption & Traceability' },
        { key: 'report_rm_inward_register', label: 'Report: RM GRN Inward Register' },
        { key: 'report_rm_stock_ledger', label: 'Report: RM Stock Ledger' }
      ]
    }
  ];

  const PERMS = [];
  const PERM_LABELS = {};
  PERM_CATEGORIES.forEach(cat => {
    cat.perms.forEach(p => {
      PERMS.push(p.key);
      PERM_LABELS[p.key] = p.label;
    });
  });

  let activeTab = 'users';
  let batchCurrentPage = 1;
  const itemsPerPage = 50;

  function render() {
    if (!Auth.isAdmin()) {
      document.getElementById('content').innerHTML = `<div class="card card-body text-danger" style="text-align:center;padding:60px;"><div style="font-size:48px;">🔒</div><h3 style="margin:16px 0 8px;">Admin Access Only</h3><p class="text-muted">You do not have permission to access this panel.</p></div>`;
      return;
    }
    const el = document.getElementById('content');
    el.innerHTML = `
      <div class="animate-in">
        <div class="flex items-center justify-between mb-6">
          <div><h2 class="font-bold" style="font-size:20px;">Admin Panel</h2><p class="text-sm text-muted mt-1">Manage users, subcontractors, vendors, operators and inspectors</p></div>
        </div>
        <div class="tabs" id="admin-tabs">
          <button class="tab-btn ${activeTab==='users'?'active':''}" data-tab="users">👤 Users</button>
          <button class="tab-btn ${activeTab==='sub'?'active':''}" data-tab="sub">🏢 Subcontractors</button>
          <button class="tab-btn ${activeTab==='vendor'?'active':''}" data-tab="vendor">🤝 Vendors</button>
          <button class="tab-btn ${activeTab==='op'?'active':''}" data-tab="op">👷 Operators</button>
          <button class="tab-btn ${activeTab==='insp'?'active':''}" data-tab="insp">🔍 Inspectors</button>
          <button class="tab-btn ${activeTab==='batches'?'active':''}" data-tab="batches">📦 Batches</button>
          <button class="tab-btn ${activeTab==='tasks'?'active':''}" data-tab="tasks">📋 Tasks</button>
          <button class="tab-btn ${activeTab==='audit'?'active':''}" data-tab="audit">🛡️ Audit Logs</button>
          <button class="tab-btn ${activeTab==='system'?'active':''}" data-tab="system">⚙️ Settings &amp; Maintenance</button>
        </div>
        <div id="admin-tab-content"></div>
      </div>
      ${userModal()}${subModal()}${vendorModal()}${opModal()}${inspectorModal()}`;

    document.querySelectorAll('#admin-tabs .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#admin-tabs .tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeTab = btn.dataset.tab;
        if (activeTab === 'batches') batchCurrentPage = 1;
        renderTab(activeTab);
      });
    });
    renderTab(activeTab);
  }

  function renderTab(tab) {
    const el = document.getElementById('admin-tab-content');
    if (!el) return;
    if (tab === 'users')  el.innerHTML = usersTab();
    if (tab === 'sub')    el.innerHTML = subTab();
    if (tab === 'vendor') el.innerHTML = vendorTab();
    if (tab === 'op')     el.innerHTML = opTab();
    if (tab === 'insp')   el.innerHTML = inspectorTab();
    if (tab === 'batches') el.innerHTML = batchesTab();
    if (tab === 'tasks')  el.innerHTML = tasksTab();
    if (tab === 'audit')  el.innerHTML = auditLogsTab();
    if (tab === 'system') el.innerHTML = systemTab();
  }

  // ── USERS TAB ───────────────────────────────────────────
  function usersTab() {
    const users = DB.Users.all();
    const rows = users.map(u => `
      <tr>
        <td class="font-semibold">${u.name}</td>
        <td class="text-muted">${u.username}</td>
        <td><span class="badge ${u.role==='admin'?'badge-purple':'badge-blue'}">${u.role}</span></td>
        <td style="max-width:300px;">${u.role==='admin'?'<span class="badge badge-purple">All Access</span>': (u.permissions||[]).map(p=>`<span class="badge badge-gray" style="margin:1px;">${PERM_LABELS[p]||p}</span>`).join('')}</td>
        <td><span class="badge ${u.active?'badge-green':'badge-red'}">${u.active?'Active':'Inactive'}</span></td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-ghost btn-xs" onclick="AdminModule.editUser('${u.id}')">✏️ Edit</button>
            ${u.username!=='admin'?`<button class="btn btn-xs ${u.active?'btn-danger':'btn-teal'}" onclick="AdminModule.toggleUser('${u.id}')">${u.active?'Disable':'Enable'}</button>`:''}
          </div>
        </td>
      </tr>`).join('');
    return `
      <div class="card animate-in">
        <div class="card-header">
          <h3>👤 System Users</h3>
          <button class="btn btn-primary btn-sm" onclick="AdminModule.openAddUser()">+ Add User</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Permissions</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="6" style="text-align:center;padding:32px;color:var(--text-muted);">No users found</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function userModal() {
    const permSections = PERM_CATEGORIES.map((cat, catIdx) => `
      <div style="margin-bottom:16px; background:rgba(0,0,0,0.02); padding:12px; border-radius:8px; border:1px solid var(--border);">
        <div class="flex items-center justify-between mb-2">
          <span style="font-size:12px; font-weight:700; color:var(--primary); text-transform:uppercase; letter-spacing:0.5px;">${cat.name}</span>
          <div class="flex gap-1">
            <button type="button" class="btn btn-ghost btn-xs text-blue" style="font-size:11px; padding:2px 6px;" onclick="AdminModule.toggleCategoryPerms(${catIdx}, true)">Select All</button>
            <button type="button" class="btn btn-ghost btn-xs text-muted" style="font-size:11px; padding:2px 6px;" onclick="AdminModule.toggleCategoryPerms(${catIdx}, false)">Clear</button>
          </div>
        </div>
        <div class="perm-grid" id="perm-cat-${catIdx}">
          ${cat.perms.map(p => `
            <div class="perm-pill">
              <input type="checkbox" id="perm-${p.key}" name="perm" value="${p.key}">
              <label for="perm-${p.key}">${p.label}</label>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');

    return `
      <div class="modal-overlay hidden" id="admin-user-modal">
        <div class="modal modal-lg" style="max-width:780px;">
          <div class="modal-header">
            <h3 id="user-modal-title">Add User</h3>
            <button class="modal-close" onclick="document.getElementById('admin-user-modal').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body" style="max-height:calc(85vh - 120px); overflow-y:auto;">
            <input type="hidden" id="user-edit-id">
            <div class="form-row">
              <div class="form-group"><label class="form-label">Full Name <span class="required">*</span></label><input type="text" id="user-name" class="form-control" placeholder="Full name"></div>
              <div class="form-group"><label class="form-label">Username <span class="required">*</span></label><input type="text" id="user-username" class="form-control" placeholder="Login username"></div>
            </div>
            <div class="form-row">
              <div class="form-group"><label class="form-label">Password <span class="required">*</span></label><input type="password" id="user-password" class="form-control" placeholder="Password"></div>
              <div class="form-group"><label class="form-label">Role <span class="required">*</span></label>
                <select id="user-role" class="form-control" onchange="AdminModule.onRoleChange()">
                  <option value="operator">Operator</option><option value="admin">Admin</option>
                </select>
              </div>
            </div>
            <div class="form-group">
              <div class="flex items-center justify-between mb-2">
                <label class="form-label mb-0" style="font-weight:700;">Module Permissions</label>
                <div class="flex gap-2">
                  <button type="button" class="btn btn-ghost btn-xs text-blue" onclick="AdminModule.toggleAllPerms(true)">Select All Modules</button>
                  <button type="button" class="btn btn-ghost btn-xs text-muted" onclick="AdminModule.toggleAllPerms(false)">Deselect All</button>
                </div>
              </div>
              <div id="perm-container">
                ${permSections}
              </div>
              <div class="form-hint mt-1">Select which functional modules and reports this user is permitted to view/operate.</div>
            </div>
            <div class="form-group">
              <label class="form-label">Status</label>
              <select id="user-active" class="form-control"><option value="true">Active</option><option value="false">Inactive</option></select>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="document.getElementById('admin-user-modal').classList.add('hidden')">Cancel</button>
            <button class="btn btn-primary" onclick="AdminModule.saveUser()">&#x1F4BE; Save User</button>
          </div>
        </div>
      </div>`;
  }

  function toggleCategoryPerms(catIdx, selectAll) {
    const cat = PERM_CATEGORIES[catIdx];
    if (!cat) return;
    cat.perms.forEach(p => {
      const cb = document.getElementById(`perm-${p.key}`);
      if (cb && !cb.disabled) cb.checked = selectAll;
    });
  }

  function toggleAllPerms(selectAll) {
    document.querySelectorAll('[name=perm]').forEach(cb => {
      if (!cb.disabled) cb.checked = selectAll;
    });
  }

  function openAddUser() {
    document.getElementById('user-edit-id').value = '';
    document.getElementById('user-modal-title').textContent = 'Add User';
    document.getElementById('user-name').value = '';
    document.getElementById('user-username').value = '';
    document.getElementById('user-password').value = '';
    document.getElementById('user-role').value = 'operator';
    document.getElementById('user-active').value = 'true';
    document.querySelectorAll('[name=perm]').forEach(cb => cb.checked = false);
    onRoleChange();
    document.getElementById('admin-user-modal').classList.remove('hidden');
  }

  function editUser(id) {
    const u = DB.Users.find(id);
    if (!u) return;
    document.getElementById('user-edit-id').value = id;
    document.getElementById('user-modal-title').textContent = 'Edit User';
    document.getElementById('user-name').value = u.name;
    document.getElementById('user-username').value = u.username;
    document.getElementById('user-password').value = '';  // Never pre-fill — user must enter new password to change it
    document.getElementById('user-role').value = u.role;
    document.getElementById('user-active').value = String(u.active);
    document.querySelectorAll('[name=perm]').forEach(cb => { cb.checked = (u.permissions||[]).includes(cb.value); });
    onRoleChange();
    document.getElementById('admin-user-modal').classList.remove('hidden');
  }

  function onRoleChange() {
    const role = document.getElementById('user-role') && document.getElementById('user-role').value;
    const allCbs = document.querySelectorAll('[name=perm]');
    if (role === 'admin') {
      allCbs.forEach(cb => { cb.checked = true; cb.disabled = true; });
    } else {
      allCbs.forEach(cb => { cb.disabled = false; });
    }
  }

  async function saveUser() {
    const id = document.getElementById('user-edit-id').value;
    const name = document.getElementById('user-name').value.trim();
    const username = document.getElementById('user-username').value.trim();
    const password = document.getElementById('user-password').value;
    const role = document.getElementById('user-role').value;
    const active = document.getElementById('user-active').value === 'true';
    const permissions = [...document.querySelectorAll('[name=perm]:checked')].map(cb => cb.value);
    if (!name || !username) { showToast('Name and username are required', 'error'); return; }
    if (!id && !password) { showToast('Password is required for new users', 'error'); return; }
    const existing = DB.Users.findByUsername(username);
    if (existing && existing.id !== id) { showToast('Username already exists', 'error'); return; }
    if (id) {
      // Editing: only update password if a new one was entered
      const updateData = { name, username, role, permissions, active };
      if (password) {
        updateData.password = await Auth.hashPassword(password);
      }
      DB.Users.update(id, updateData);
      try { if (DB.AuditLogs) DB.AuditLogs.log('User Updated', 'user_mgmt', `Updated details for user: ${username}`); } catch(e){}
      showToast('User updated successfully', 'success');
    } else {
      const hashed = await Auth.hashPassword(password);
      DB.Users.insert({ name, username, password: hashed, role, permissions, active });
      try { if (DB.AuditLogs) DB.AuditLogs.log('User Created', 'user_mgmt', `Created user: ${username} (${role})`); } catch(e){}
      showToast('User created successfully', 'success');
    }
    document.getElementById('admin-user-modal').classList.add('hidden');
    renderTab('users');
  }

  function toggleUser(id) {
    const u = DB.Users.find(id);
    if (!u) return;
    if (u.username === 'admin') { showToast('Cannot disable the main admin account', 'error'); return; }
    DB.Users.update(id, { active: !u.active });
    try { if (DB.AuditLogs) DB.AuditLogs.log('User Status Changed', 'user_mgmt', `User ${u.username} set to ${u.active ? 'disabled' : 'enabled'}`); } catch(e){}
    showToast('User ' + (u.active ? 'disabled' : 'enabled'), 'success');
    renderTab('users');
  }

  // ── SUBCONTRACTORS TAB ──────────────────────────────────
  function subTab() {
    const subs = DB.Subcontractors.all();
    const rows = subs.map(s => `
      <tr>
        <td class="font-semibold">${s.name}</td>
        <td>${s.contactPerson||'—'}</td>
        <td>${s.phone||'—'}</td>
        <td>${s.address||'—'}</td>
        <td><span class="badge ${s.active?'badge-green':'badge-red'}">${s.active?'Active':'Inactive'}</span></td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-ghost btn-xs" onclick="AdminModule.editSub('${s.id}')">&#x270F;&#xFE0F; Edit</button>
            <button class="btn btn-xs ${s.active?'btn-danger':'btn-teal'}" onclick="AdminModule.toggleSub('${s.id}')">${s.active?'Disable':'Enable'}</button>
          </div>
        </td>
      </tr>`).join('');
    return `
      <div class="card animate-in">
        <div class="card-header">
          <h3>&#x1F3E2; Subcontractors</h3>
          <button class="btn btn-primary btn-sm" onclick="AdminModule.openAddSub()">+ Add Subcontractor</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Contact Person</th><th>Phone</th><th>Address</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows||'<tr><td colspan="6" style="text-align:center;padding:32px;color:var(--text-muted);">No subcontractors found</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function subModal() {
    return `
      <div class="modal-overlay hidden" id="admin-sub-modal">
        <div class="modal modal-sm">
          <div class="modal-header">
            <h3 id="sub-modal-title">Add Subcontractor</h3>
            <button class="modal-close" onclick="document.getElementById('admin-sub-modal').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body">
            <input type="hidden" id="sub-edit-id">
            <div class="form-group"><label class="form-label">Name <span class="required">*</span></label><input type="text" id="sub-name" class="form-control" placeholder="Subcontractor name"></div>
            <div class="form-group"><label class="form-label">Contact Person</label><input type="text" id="sub-contact" class="form-control" placeholder="Contact person name"></div>
            <div class="form-group"><label class="form-label">Phone</label><input type="text" id="sub-phone" class="form-control" placeholder="Phone number"></div>
            <div class="form-group"><label class="form-label">Address</label><textarea id="sub-address" class="form-control" rows="2" placeholder="Address"></textarea></div>
            <div class="form-group"><label class="form-label">Status</label><select id="sub-active" class="form-control"><option value="true">Active</option><option value="false">Inactive</option></select></div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="document.getElementById('admin-sub-modal').classList.add('hidden')">Cancel</button>
            <button class="btn btn-primary" onclick="AdminModule.saveSub()">Save</button>
          </div>
        </div>
      </div>`;
  }

  function openAddSub() {
    document.getElementById('sub-edit-id').value = '';
    document.getElementById('sub-modal-title').textContent = 'Add Subcontractor';
    ['sub-name','sub-contact','sub-phone'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('sub-address').value = '';
    document.getElementById('sub-active').value = 'true';
    document.getElementById('admin-sub-modal').classList.remove('hidden');
  }

  function editSub(id) {
    const s = DB.Subcontractors.find(id);
    if (!s) return;
    document.getElementById('sub-edit-id').value = id;
    document.getElementById('sub-modal-title').textContent = 'Edit Subcontractor';
    document.getElementById('sub-name').value = s.name;
    document.getElementById('sub-contact').value = s.contactPerson||'';
    document.getElementById('sub-phone').value = s.phone||'';
    document.getElementById('sub-address').value = s.address||'';
    document.getElementById('sub-active').value = String(s.active);
    document.getElementById('admin-sub-modal').classList.remove('hidden');
  }

  function saveSub() {
    const id = document.getElementById('sub-edit-id').value;
    const name = document.getElementById('sub-name').value.trim();
    if (!name) { showToast('Name is required', 'error'); return; }
    const data = { name, contactPerson: document.getElementById('sub-contact').value.trim(), phone: document.getElementById('sub-phone').value.trim(), address: document.getElementById('sub-address').value.trim(), active: document.getElementById('sub-active').value === 'true' };
    if (id) { DB.Subcontractors.update(id, data); showToast('Subcontractor updated', 'success'); }
    else { DB.Subcontractors.insert(data); showToast('Subcontractor added', 'success'); }
    document.getElementById('admin-sub-modal').classList.add('hidden');
    renderTab('sub');
  }

  function toggleSub(id) {
    const s = DB.Subcontractors.find(id);
    if (!s) return;
    DB.Subcontractors.update(id, { active: !s.active });
    showToast('Subcontractor ' + (s.active ? 'disabled' : 'enabled'), 'success');
    renderTab('sub');
  }

  // ── VENDORS TAB ─────────────────────────────────────────
  function vendorTab() {
    const vendors = DB.Vendors.all();
    const rows = vendors.map(v => `
      <tr>
        <td class="font-semibold">${v.name}</td>
        <td><span class="badge ${v.department==='deflashing'?'badge-amber':'badge-teal'}">${v.department==='deflashing'?'DE Flashing':'Trimming'}</span></td>
        <td>${v.contactPerson||'—'}</td>
        <td>${v.phone||'—'}</td>
        <td><span class="badge ${v.active?'badge-green':'badge-red'}">${v.active?'Active':'Inactive'}</span></td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-ghost btn-xs" onclick="AdminModule.editVendor('${v.id}')">Edit</button>
            <button class="btn btn-xs ${v.active?'btn-danger':'btn-teal'}" onclick="AdminModule.toggleVendor('${v.id}')">${v.active?'Disable':'Enable'}</button>
          </div>
        </td>
      </tr>`).join('');
    return `
      <div class="card animate-in">
        <div class="card-header">
          <h3>Vendors</h3>
          <button class="btn btn-primary btn-sm" onclick="AdminModule.openAddVendor()">+ Add Vendor</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Department</th><th>Contact Person</th><th>Phone</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows||'<tr><td colspan="6" style="text-align:center;padding:32px;color:var(--text-muted);">No vendors found</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function vendorModal() {
    return `
      <div class="modal-overlay hidden" id="admin-vendor-modal">
        <div class="modal modal-sm">
          <div class="modal-header">
            <h3 id="vendor-modal-title">Add Vendor</h3>
            <button class="modal-close" onclick="document.getElementById('admin-vendor-modal').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body">
            <input type="hidden" id="vendor-edit-id">
            <div class="form-group"><label class="form-label">Vendor Name <span class="required">*</span></label><input type="text" id="vendor-name" class="form-control" placeholder="Vendor name"></div>
            <div class="form-group"><label class="form-label">Department <span class="required">*</span></label>
              <select id="vendor-dept" class="form-control"><option value="deflashing">Manual DE Flashing</option><option value="trimming">Trimming</option></select>
            </div>
            <div class="form-group"><label class="form-label">Contact Person</label><input type="text" id="vendor-contact" class="form-control" placeholder="Contact person"></div>
            <div class="form-group"><label class="form-label">Phone</label><input type="text" id="vendor-phone" class="form-control" placeholder="Phone number"></div>
            <div class="form-group"><label class="form-label">Status</label><select id="vendor-active" class="form-control"><option value="true">Active</option><option value="false">Inactive</option></select></div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="document.getElementById('admin-vendor-modal').classList.add('hidden')">Cancel</button>
            <button class="btn btn-primary" onclick="AdminModule.saveVendor()">Save</button>
          </div>
        </div>
      </div>`;
  }

  function openAddVendor() {
    document.getElementById('vendor-edit-id').value = '';
    document.getElementById('vendor-modal-title').textContent = 'Add Vendor';
    ['vendor-name','vendor-contact','vendor-phone'].forEach(id => document.getElementById(id).value = '');
    document.getElementById('vendor-dept').value = 'deflashing';
    document.getElementById('vendor-active').value = 'true';
    document.getElementById('admin-vendor-modal').classList.remove('hidden');
  }

  function editVendor(id) {
    const v = DB.Vendors.find(id);
    if (!v) return;
    document.getElementById('vendor-edit-id').value = id;
    document.getElementById('vendor-modal-title').textContent = 'Edit Vendor';
    document.getElementById('vendor-name').value = v.name;
    document.getElementById('vendor-dept').value = v.department;
    document.getElementById('vendor-contact').value = v.contactPerson||'';
    document.getElementById('vendor-phone').value = v.phone||'';
    document.getElementById('vendor-active').value = String(v.active);
    document.getElementById('admin-vendor-modal').classList.remove('hidden');
  }

  function saveVendor() {
    const id = document.getElementById('vendor-edit-id').value;
    const name = document.getElementById('vendor-name').value.trim();
    const department = document.getElementById('vendor-dept').value;
    if (!name || !department) { showToast('Name and department are required', 'error'); return; }
    const data = { name, department, contactPerson: document.getElementById('vendor-contact').value.trim(), phone: document.getElementById('vendor-phone').value.trim(), active: document.getElementById('vendor-active').value === 'true' };
    if (id) { DB.Vendors.update(id, data); showToast('Vendor updated', 'success'); }
    else { DB.Vendors.insert(data); showToast('Vendor added', 'success'); }
    document.getElementById('admin-vendor-modal').classList.add('hidden');
    renderTab('vendor');
  }

  function toggleVendor(id) {
    const v = DB.Vendors.find(id);
    if (!v) return;
    DB.Vendors.update(id, { active: !v.active });
    showToast('Vendor ' + (v.active ? 'disabled' : 'enabled'), 'success');
    renderTab('vendor');
  }

  // ── OPERATORS TAB ────────────────────────────────────────
  function opTab() {
    const ops = DB.Operators.all();
    const rows = ops.map(o => `
      <tr>
        <td class="font-semibold">${o.name}</td>
        <td class="text-muted">${o.employeeId||'—'}</td>
        <td><span class="badge ${o.active?'badge-green':'badge-red'}">${o.active?'Active':'Inactive'}</span></td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-ghost btn-xs" onclick="AdminModule.editOp('${o.id}')">Edit</button>
            <button class="btn btn-xs ${o.active?'btn-danger':'btn-teal'}" onclick="AdminModule.toggleOp('${o.id}')">${o.active?'Disable':'Enable'}</button>
          </div>
        </td>
      </tr>`).join('');
    return `
      <div class="card animate-in">
        <div class="card-header">
          <h3>Operators</h3>
          <button class="btn btn-primary btn-sm" onclick="AdminModule.openAddOp()">+ Add Operator</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Employee ID</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows||'<tr><td colspan="4" style="text-align:center;padding:32px;color:var(--text-muted);">No operators found</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function opModal() {
    return `
      <div class="modal-overlay hidden" id="admin-op-modal">
        <div class="modal modal-sm">
          <div class="modal-header">
            <h3 id="op-modal-title">Add Operator</h3>
            <button class="modal-close" onclick="document.getElementById('admin-op-modal').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body">
            <input type="hidden" id="op-edit-id">
            <div class="form-group"><label class="form-label">Operator Name <span class="required">*</span></label><input type="text" id="op-name" class="form-control" placeholder="Full name"></div>
            <div class="form-group"><label class="form-label">Employee ID</label><input type="text" id="op-empid" class="form-control" placeholder="Employee ID"></div>
            <div class="form-group"><label class="form-label">Status</label><select id="op-active" class="form-control"><option value="true">Active</option><option value="false">Inactive</option></select></div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="document.getElementById('admin-op-modal').classList.add('hidden')">Cancel</button>
            <button class="btn btn-primary" onclick="AdminModule.saveOp()">Save</button>
          </div>
        </div>
      </div>`;
  }

  function openAddOp() {
    document.getElementById('op-edit-id').value = '';
    document.getElementById('op-modal-title').textContent = 'Add Operator';
    document.getElementById('op-name').value = '';
    document.getElementById('op-empid').value = '';
    document.getElementById('op-active').value = 'true';
    document.getElementById('admin-op-modal').classList.remove('hidden');
  }

  function editOp(id) {
    const o = DB.Operators.find(id);
    if (!o) return;
    document.getElementById('op-edit-id').value = id;
    document.getElementById('op-modal-title').textContent = 'Edit Operator';
    document.getElementById('op-name').value = o.name;
    document.getElementById('op-empid').value = o.employeeId||'';
    document.getElementById('op-active').value = String(o.active);
    document.getElementById('admin-op-modal').classList.remove('hidden');
  }

  function saveOp() {
    const id = document.getElementById('op-edit-id').value;
    const name = document.getElementById('op-name').value.trim();
    if (!name) { showToast('Operator name is required', 'error'); return; }
    const data = { name, employeeId: document.getElementById('op-empid').value.trim(), active: document.getElementById('op-active').value === 'true' };
    if (id) { DB.Operators.update(id, data); showToast('Operator updated', 'success'); }
    else { DB.Operators.insert(data); showToast('Operator added', 'success'); }
    document.getElementById('admin-op-modal').classList.add('hidden');
    renderTab('op');
  }

  function toggleOp(id) {
    const o = DB.Operators.find(id);
    if (!o) return;
    DB.Operators.update(id, { active: !o.active });
    showToast('Operator ' + (o.active ? 'disabled' : 'enabled'), 'success');
    renderTab('op');
  }

  // ── INSPECTORS TAB ───────────────────────────────────────
  function inspectorTab() {
    const ins = DB.Inspectors.all();
    const rows = ins.map(o => `
      <tr>
        <td class="font-semibold">${o.name}</td>
        <td class="text-muted">${o.employeeId||'—'}</td>
        <td><span class="badge ${o.active?'badge-green':'badge-red'}">${o.active?'Active':'Inactive'}</span></td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-ghost btn-xs" onclick="AdminModule.editInspector('${o.id}')">Edit</button>
            <button class="btn btn-xs ${o.active?'btn-danger':'btn-teal'}" onclick="AdminModule.toggleInspector('${o.id}')">${o.active?'Disable':'Enable'}</button>
          </div>
        </td>
      </tr>`).join('');
    return `
      <div class="card animate-in">
        <div class="card-header">
          <h3>Inspectors</h3>
          <button class="btn btn-primary btn-sm" onclick="AdminModule.openAddInspector()">+ Add Inspector</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Employee ID</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows||'<tr><td colspan="4" style="text-align:center;padding:32px;color:var(--text-muted);">No inspectors found</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function inspectorModal() {
    return `
      <div class="modal-overlay hidden" id="admin-inspector-modal">
        <div class="modal modal-sm">
          <div class="modal-header">
            <h3 id="inspector-modal-title">Add Inspector</h3>
            <button class="modal-close" onclick="document.getElementById('admin-inspector-modal').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body">
            <input type="hidden" id="inspector-edit-id">
            <div class="form-group"><label class="form-label">Inspector Name <span class="required">*</span></label><input type="text" id="inspector-name" class="form-control" placeholder="Full name"></div>
            <div class="form-group"><label class="form-label">Employee ID</label><input type="text" id="inspector-empid" class="form-control" placeholder="Employee ID"></div>
            <div class="form-group"><label class="form-label">Status</label><select id="inspector-active" class="form-control"><option value="true">Active</option><option value="false">Inactive</option></select></div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="document.getElementById('admin-inspector-modal').classList.add('hidden')">Cancel</button>
            <button class="btn btn-primary" onclick="AdminModule.saveInspector()">Save</button>
          </div>
        </div>
      </div>`;
  }

  function openAddInspector() {
    document.getElementById('inspector-edit-id').value = '';
    document.getElementById('inspector-modal-title').textContent = 'Add Inspector';
    document.getElementById('inspector-name').value = '';
    document.getElementById('inspector-empid').value = '';
    document.getElementById('inspector-active').value = 'true';
    document.getElementById('admin-inspector-modal').classList.remove('hidden');
  }

  function editInspector(id) {
    const o = DB.Inspectors.find(id);
    if (!o) return;
    document.getElementById('inspector-edit-id').value = id;
    document.getElementById('inspector-modal-title').textContent = 'Edit Inspector';
    document.getElementById('inspector-name').value = o.name;
    document.getElementById('inspector-empid').value = o.employeeId||'';
    document.getElementById('inspector-active').value = String(o.active);
    document.getElementById('admin-inspector-modal').classList.remove('hidden');
  }

  function saveInspector() {
    const id = document.getElementById('inspector-edit-id').value;
    const name = document.getElementById('inspector-name').value.trim();
    if (!name) { showToast('Inspector name is required', 'error'); return; }
    const data = { name, employeeId: document.getElementById('inspector-empid').value.trim(), active: document.getElementById('inspector-active').value === 'true' };
    if (id) { DB.Inspectors.update(id, data); showToast('Inspector updated', 'success'); }
    else { DB.Inspectors.insert(data); showToast('Inspector added', 'success'); }
    document.getElementById('admin-inspector-modal').classList.add('hidden');
    renderTab('insp');
  }

  function toggleInspector(id) {
    const o = DB.Inspectors.find(id);
    if (!o) return;
    DB.Inspectors.update(id, { active: !o.active });
    showToast('Inspector ' + (o.active ? 'disabled' : 'enabled'), 'success');
    renderTab('insp');
  }

  // ── Monthly Physical Stock Taking & Audit Barcode Scan Configuration ──
  const AUDIT_PROD_AGE_CONFIG_KEY = 'jmpl_audit_prod_age_config';
  const DEFAULT_AUDIT_PROD_AGE_CONFIG = {
    enabled: true,
    thresholdDays: 30,
    mode: 'exceed_only', // 'exceed_only' or 'always'
    soundAlert: true
  };

  function getAuditProdAgeConfig() {
    try {
      const raw = localStorage.getItem(AUDIT_PROD_AGE_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          enabled: parsed.enabled !== false,
          thresholdDays: (parsed.thresholdDays && !isNaN(parsed.thresholdDays) && Number(parsed.thresholdDays) > 0) ? Number(parsed.thresholdDays) : 30,
          mode: parsed.mode === 'always' ? 'always' : 'exceed_only',
          soundAlert: parsed.soundAlert !== false
        };
      }
    } catch (e) {
      console.warn('Failed to parse audit prod age config', e);
    }
    return { ...DEFAULT_AUDIT_PROD_AGE_CONFIG };
  }

  function saveAuditProdAgeConfig(cfg) {
    try {
      const current = getAuditProdAgeConfig();
      const updated = {
        ...current,
        ...cfg,
        thresholdDays: Math.max(1, parseInt(cfg.thresholdDays || 30, 10))
      };
      localStorage.setItem(AUDIT_PROD_AGE_CONFIG_KEY, JSON.stringify(updated));
      return updated;
    } catch (e) {
      console.error('Error saving audit prod age config', e);
      return null;
    }
  }

  function saveAuditProdAgeConfigFromUi() {
    const enabled = document.getElementById('admin-audit-age-enabled')?.checked ?? true;
    const thresholdDays = parseInt(document.getElementById('admin-audit-age-threshold')?.value || '30', 10);
    const mode = document.getElementById('admin-audit-age-mode')?.value || 'exceed_only';
    const soundAlert = document.getElementById('admin-audit-age-sound')?.checked ?? true;

    if (isNaN(thresholdDays) || thresholdDays < 1) {
      showToast('Please enter a valid threshold in days (minimum 1 day)', 'warning');
      return;
    }

    const saved = saveAuditProdAgeConfig({
      enabled,
      thresholdDays,
      mode,
      soundAlert
    });

    if (saved) {
      showToast(`Stock Audit Production Age Alert saved (${saved.thresholdDays} days, ${saved.enabled ? 'Enabled' : 'Disabled'})`, 'success');
      renderTab('system');
    }
  }

  function systemTab() {
    const isLocalBackup = localStorage.getItem('jmpl_db_is_local_backup') === 'true';
    const statusHtml = isLocalBackup 
      ? `<span class="badge badge-amber" style="padding:6px 12px; font-size:12px;">🟡 Local Backup Database Sandbox (Offline Read-Only)</span>`
      : `<span class="badge badge-green" style="padding:6px 12px; font-size:12px;">🟢 Live Online Database (Cloud Sync Active)</span>`;

    const switchBtnText = isLocalBackup ? 'Switch to Cloud Database' : 'Switch to Local Sandbox';
    const switchBtnClass = isLocalBackup ? 'btn-teal' : 'btn-secondary';
    const ageConfig = getAuditProdAgeConfig();

    return `
      <!-- Stock Taking & Audit Barcode Scan Aging Alert Configuration Card -->
      <div class="card animate-in" style="margin-bottom:24px; border-left:4px solid var(--accent-blue);">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
          <div>
            <h3 style="display:flex; align-items:center; gap:8px;">
              🛡️ Physical Stock Taking &amp; Audit Barcode Scan Configuration
            </h3>
            <p class="text-xs text-muted" style="margin-top:4px; margin-bottom:0;">
              Configure production date checking and aging alert threshold when scanning batch barcodes/QR codes (Rapid scan &amp; Normal scan)
            </p>
          </div>
          <span class="badge ${ageConfig.enabled ? 'badge-green' : 'badge-gray'}">
            ${ageConfig.enabled ? '✓ Aging Alerts Active' : '✕ Alerts Disabled'}
          </span>
        </div>
        <div class="card-body">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:20px; margin-bottom:20px;">
            
            <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:16px;">
              <div class="flex items-center gap-2 mb-2">
                <input type="checkbox" id="admin-audit-age-enabled" ${ageConfig.enabled ? 'checked' : ''} style="width:18px; height:18px; cursor:pointer;">
                <label for="admin-audit-age-enabled" class="font-bold text-sm" style="cursor:pointer; margin:0;">
                  Enable Production Date Age Notification
                </label>
              </div>
              <p class="text-xs text-muted" style="margin-left:26px; margin-bottom:0;">
                When enabled, batch barcode/QR scans in Stock Audit will compute elapsed days from production date and trigger aging notifications.
              </p>
            </div>

            <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:16px;">
              <label for="admin-audit-age-threshold" class="font-bold text-sm block mb-1">
                ⏳ Alert Threshold: How many days old on Production date
              </label>
              <div style="display:flex; align-items:center; gap:8px;">
                <input type="number" id="admin-audit-age-threshold" min="1" max="3650" class="form-control" style="max-width:140px; font-weight:bold; font-size:15px;" value="${ageConfig.thresholdDays}">
                <span class="text-sm font-semibold text-muted">Days</span>
              </div>
              <p class="text-xs text-muted mt-1" style="margin-bottom:0;">
                Batches with production age &ge; this value trigger an alert warning of aging stock. (Default: 30 days)
              </p>
            </div>

            <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:16px;">
              <label for="admin-audit-age-mode" class="font-bold text-sm block mb-1">
                🔔 Notification Display Behavior
              </label>
              <select id="admin-audit-age-mode" class="form-control">
                <option value="exceed_only" ${ageConfig.mode === 'exceed_only' ? 'selected' : ''}>Alert only when age exceeds threshold (Aging Warning)</option>
                <option value="always" ${ageConfig.mode === 'always' ? 'selected' : ''}>Always display age on every scan (Highlight if over threshold)</option>
              </select>
              <p class="text-xs text-muted mt-1" style="margin-bottom:0;">
                Choose whether to notify on all batch scans or only when older than configured days threshold.
              </p>
            </div>

            <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:16px;">
              <div class="flex items-center gap-2 mb-2">
                <input type="checkbox" id="admin-audit-age-sound" ${ageConfig.soundAlert ? 'checked' : ''} style="width:18px; height:18px; cursor:pointer;">
                <label for="admin-audit-age-sound" class="font-bold text-sm" style="cursor:pointer; margin:0;">
                  🔊 Play Warning Tone on Aging Batch
                </label>
              </div>
              <p class="text-xs text-muted" style="margin-left:26px; margin-bottom:0;">
                Plays an audible warning chime when an aging batch exceeding the production date threshold is scanned.
              </p>
            </div>

          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; border-top:1px solid var(--border); padding-top:16px; flex-wrap:wrap; gap:12px;">
            <div class="text-xs text-muted">
              📌 Applied immediately to both <strong>Rapid Scan</strong> and <strong>Standard Modal Scan</strong> in Monthly Stock Taking &amp; Audit.
            </div>
            <button class="btn btn-primary" onclick="AdminModule.saveAuditProdAgeConfigFromUi()">
              💾 Save Stock Audit Configuration
            </button>
          </div>
        </div>
      </div>

      <!-- Connection Mode -->
      <div class="card animate-in" style="margin-bottom:24px;">
        <div class="card-header">
          <h3>🔌 Database Connection Status</h3>
        </div>
        <div class="card-body" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px;">
          <div>
            <div style="margin-bottom:8px;">${statusHtml}</div>
            <p class="text-xs text-muted" style="max-width:480px;">
              You can toggle between the live cloud database and a local offline sandbox. 
              The local sandbox allows you to safely verify database history or inspect older backups without affecting the live cloud database.
            </p>
          </div>
          <button class="btn ${switchBtnClass}" onclick="AdminModule.toggleDatabaseMode()">${switchBtnText}</button>
        </div>
      </div>

      <!-- Backup & Restore Operations -->
      <div class="card animate-in" style="margin-bottom:24px;">
        <div class="card-header">
          <h3>📦 Database Backup &amp; Restore</h3>
        </div>
        <div class="card-body" style="display:flex; flex-direction:column; gap:20px;">
          <div style="display:flex; justify-content:space-between; align-items:center; border:1px solid var(--border); padding:16px; border-radius:8px; flex-wrap:wrap; gap:12px;">
            <div>
              <h4 class="font-bold" style="font-size:14px; margin-bottom:4px;">Backup Database</h4>
              <p class="text-xs text-muted" style="max-width:480px;">Downloads a JSON snapshot of the currently active database (including all inventory parts, batch history, logs, and tracking records).</p>
            </div>
            <button class="btn btn-primary" onclick="AdminModule.triggerBackupExport()">📥 Download Backup JSON</button>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; border:1px solid var(--border); padding:16px; border-radius:8px; flex-wrap:wrap; gap:12px;">
            <div>
              <h4 class="font-bold" style="font-size:14px; margin-bottom:4px;">Restore / Upload to Local Sandbox</h4>
              <p class="text-xs text-muted" style="max-width:480px;">Upload a previously downloaded JSON database backup. The data will be loaded into the **local sandbox** (never overwriting the live database).</p>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <input type="file" id="db-restore-file" accept=".json" style="display:none;" onchange="AdminModule.triggerBackupImport(this)">
              <button class="btn btn-teal" onclick="document.getElementById('db-restore-file').click()">📤 Upload Backup JSON</button>
            </div>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; border:1px solid var(--border); padding:16px; border-radius:8px; flex-wrap:wrap; gap:12px; margin-top: 12px;">
            <div>
              <h4 class="font-bold" style="font-size:14px; margin-bottom:4px; color:var(--accent-red);">Restore / Overwrite Live Cloud Database</h4>
              <p class="text-xs text-muted" style="max-width:480px;">Upload a JSON database backup and restore it directly to the **Live Online Firestore DB**. <strong style="color:var(--accent-red);">WARNING: This will completely overwrite all current cloud database records.</strong></p>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <input type="file" id="db-restore-live-file" accept=".json" style="display:none;" onchange="AdminModule.triggerBackupImportLive(this)">
              <button class="btn btn-red" onclick="document.getElementById('db-restore-live-file').click()">🔥 Restore to Online DB</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card animate-in">
        <div class="card-header">
          <h3>⚙️ System Maintenance</h3>
        </div>
        <div class="card-body">
          <div class="alert alert-danger" style="margin-bottom: 24px; padding: 16px; background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.2); border-radius: 8px;">
            <h4 class="font-bold text-danger" style="margin-bottom: 8px; font-size:15px;">⚠️ Danger Zone</h4>
            <p class="text-sm text-muted">The actions listed here are permanent database operations. They cannot be undone.</p>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; padding: 20px; border: 1px solid var(--border-color); border-radius: 8px; background:var(--bg-card); flex-wrap:wrap; gap:16px; margin-bottom:16px;">
            <div>
              <h4 class="font-bold" style="font-size:15px; margin-bottom:4px;">⚡ Stock Audit Missing Batches Status Sync</h4>
              <p class="text-xs text-muted" style="max-width: 480px;">
                Evaluates physical stock audit discrepancy batches against post-audit transactions across all factory movements, rejections, and losses. Automatically flags untransacted discrepancy batches as <strong>Missing</strong> and reactivates transacted/scanned batches to <strong>Active</strong>.
              </p>
            </div>
            <button class="btn btn-warning" onclick="AdminModule.syncMissingBatchesStatus()">⚡ Sync Missing Batches Status</button>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; padding: 20px; border: 1px solid var(--border-color); border-radius: 8px; background:var(--bg-card); flex-wrap:wrap; gap:16px;">
            <div>
              <h4 class="font-bold" style="font-size:15px; margin-bottom:4px;">Clear Production &amp; Sales Data</h4>
              <p class="text-xs text-muted" style="max-width: 480px;">Deletes all batches, department movements, inspection records, sales records, recheck history, and production schedules. <strong>All master registers (Users, Inventory Master Parts, Subcontractors, Vendors, Operators, and Inspectors) will be preserved.</strong></p>
            </div>
            <button class="btn btn-danger" onclick="AdminModule.clearTransactionData()">Clear Transactional Data</button>
          </div>
        </div>
      </div>`;
  }

  function clearTransactionData() {
    const text = 'Are you sure you want to clear all transactional data (batches, movements, schedules, sales)? This action is permanent and cannot be undone!';
    if (!confirm(text)) return;

    const code = prompt('Please type "CONFIRM CLEAR" (case-sensitive) to proceed:');
    if (code !== 'CONFIRM CLEAR') {
      showToast('Action cancelled: Confirmation code was incorrect.', 'warning');
      return;
    }

    try {
      DB.clearTable('batches');
      DB.clearTable('stageRecords');
      DB.clearTable('lossTracker');
      DB.clearTable('rejectionTracker');
      DB.clearTable('recheckTracker');
      DB.clearTable('stockUploads');
      DB.clearTable('sales');
      DB.clearTable('productionRecords');
      DB.clearTable('monthlyPlans');
      DB.clearTable('productionSchedules');

      showToast('All production, schedule, and sales data cleared successfully!', 'success');
      App.navigate('dashboard');
    } catch (e) {
      console.error(e);
      showToast('Error resetting database: ' + e.message, 'error');
    }
  }

  function toggleDatabaseMode() {
    const isLocal = localStorage.getItem('jmpl_db_is_local_backup') === 'true';
    const newMode = !isLocal;
    localStorage.setItem('jmpl_db_is_local_backup', String(newMode));
    showToast(newMode ? 'Switched to Local Backup Sandbox!' : 'Switched to Live Cloud Database!', 'success');
    setTimeout(() => {
      window.location.reload();
    }, 1000);
  }

  function triggerBackupExport() {
    try {
      const json = DB.exportBackupJSON();
      const isLocal = localStorage.getItem('jmpl_db_is_local_backup') === 'true';
      const filename = `JMPL_DB_Backup_${isLocal ? 'Sandbox' : 'Live'}_${new Date().toISOString().slice(0, 10)}.json`;
      
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Database backup downloaded successfully', 'success');
    } catch (e) {
      console.error(e);
      showToast('Backup download failed: ' + e.message, 'error');
    }
  }

  function triggerBackupImport(input) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    const reader = new FileReader();
    reader.onload = function(e) {
      const res = DB.importBackupJSON(e.target.result);
      if (res.ok) {
        showToast('Database restored to Local Sandbox successfully! Switching connection mode...', 'success');
        localStorage.setItem('jmpl_db_is_local_backup', 'true');
        setTimeout(() => {
          window.location.reload();
        }, 1500);
      } else {
        showToast('Database restore failed: ' + res.error, 'error');
      }
    };
    reader.readAsText(file);
  }

  function triggerBackupImportLive(input) {
    if (!input.files || !input.files[0]) return;
    const file = input.files[0];
    
    const confirmRestore = confirm(
      `⚠️ WARNING: RESTORE TO ONLINE DATABASE ⚠️\n\nYou are about to restore the backup file "${file.name}" to the LIVE cloud Firestore database.\n\nThis will completely delete all existing data in your live cloud database and overwrite it with the backup contents.\n\nThis action CANNOT be undone.\n\nAre you absolutely sure you want to proceed?`
    );
    
    if (!confirmRestore) {
      input.value = '';
      return;
    }
    
    const finalConfirm = prompt(
      `To confirm this destructive action, please type the word "RESTORE" in capital letters below:`
    );
    
    if (finalConfirm !== 'RESTORE') {
      showToast('Restore cancelled. Confirmation word was incorrect.', 'warning');
      input.value = '';
      return;
    }
    
    showToast('Starting online restore, please do not close the browser...', 'info');
    
    const reader = new FileReader();
    reader.onload = async function(e) {
      const res = await DB.restoreToOnlineDB(e.target.result);
      if (res.ok) {
        showToast('Live Cloud Database restored successfully!', 'success');
        localStorage.setItem('jmpl_db_is_local_backup', 'false');
        setTimeout(() => {
          window.location.reload();
        }, 1500);
      } else {
        showToast('Online Database restore failed: ' + res.error, 'error');
      }
      input.value = '';
    };
    reader.readAsText(file);
  }

  function tasksTab() {
    const tasks = DB.Tasks.all();
    const pendingTasks = tasks.filter(t => t.status === 'pending');
    const inProgressTasks = tasks.filter(t => t.status === 'in_progress');
    const completedTasks = tasks.filter(t => t.status === 'completed');
    const cancelledTasks = tasks.filter(t => t.status === 'cancelled');

    const statusLabels = {
      pending: '<span class="badge badge-amber">Pending</span>',
      in_progress: '<span class="badge badge-blue">In Progress</span>',
      completed: '<span class="badge badge-green">Completed</span>',
      cancelled: '<span class="badge badge-red">Cancelled</span>'
    };

    const userOpts = DB.Users.all().map(u => `<option value="${u.id}">${u.name}</option>`).join('');
    const jmrefOpts = DB.Master.all().map(m => `<option value="${m.jmrefNo}">${m.jmrefNo} (${m.partNo})</option>`).join('');

    const rows = tasks.map(t => {
      const formattedDate = (t.createdAt || '').slice(0, 16).replace('T', ' ');
      return `
        <tr>
          <td class="font-semibold text-blue">${t.title}</td>
          <td><span class="badge badge-teal">${t.jmrefNo}</span></td>
          <td>${t.assignedToName || '—'}</td>
          <td>${statusLabels[t.status] || t.status}</td>
          <td>${t.createdByName || '—'}</td>
          <td class="text-sm text-muted">${formattedDate}</td>
          <td>
            <button class="btn btn-ghost btn-xs" onclick="AdminModule.viewTaskDetails('${t.id}')">⏳ Details &amp; History</button>
          </td>
        </tr>`;
    }).join('');

    return `
      <div>
        <!-- Stats Row -->
        <div class="dashboard-stats-grid-6" style="grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); margin-bottom: 20px; gap:16px;">
          <div class="stat-card blue">
            <div class="stat-label">Total Tasks</div>
            <div class="stat-value blue" style="font-size:20px;">${tasks.length}</div>
          </div>
          <div class="stat-card amber">
            <div class="stat-label">Pending Tasks</div>
            <div class="stat-value amber" style="font-size:20px;">${pendingTasks.length}</div>
          </div>
          <div class="stat-card blue">
            <div class="stat-label">In Progress</div>
            <div class="stat-value blue" style="font-size:20px;">${inProgressTasks.length}</div>
          </div>
          <div class="stat-card green">
            <div class="stat-label">Completed</div>
            <div class="stat-value green" style="font-size:20px;">${completedTasks.length}</div>
          </div>
        </div>

        <!-- Tasks Table -->
        <div class="card">
          <div class="card-header flex justify-between items-center" style="padding: 12px 20px;">
            <h3 style="margin:0;">🗂️ Task Assignments</h3>
            <button class="btn btn-primary btn-sm" onclick="AdminModule.openCreateTask()">➕ Create New Task</button>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Task Title</th>
                  <th>JMREF No</th>
                  <th>Assigned To</th>
                  <th>Status</th>
                  <th>Created By</th>
                  <th>Created Date</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${rows || '<tr><td colspan="7" class="text-center text-muted" style="padding:20px;">No tasks registered yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
        
        <!-- Admin Task Details Modal -->
        <div class="modal-overlay hidden" id="admin-task-detail-modal">
          <div class="modal modal-md" style="max-width: 600px;">
            <div class="modal-header">
              <h3>⏳ Task Details &amp; Timeline History</h3>
              <button class="modal-close" onclick="document.getElementById('admin-task-detail-modal').classList.add('hidden')">&#x2715;</button>
            </div>
            <div class="modal-body" style="max-height: 70vh; overflow-y: auto;">
              <div style="background: var(--bg-input); padding: 14px; border-radius: 8px; margin-bottom: 20px; border: 1px solid var(--border);">
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 13px;">
                  <div>
                    <span class="text-xs text-muted" style="text-transform:uppercase; font-weight:600;">Task Title</span>
                    <div class="font-semibold" id="adm-task-title"></div>
                  </div>
                  <div>
                    <span class="text-xs text-muted" style="text-transform:uppercase; font-weight:600;">JMREF No</span>
                    <div class="font-semibold" id="adm-task-jmref"></div>
                  </div>
                  <div style="grid-column: span 2;">
                    <span class="text-xs text-muted" style="text-transform:uppercase; font-weight:600;">Description</span>
                    <div style="white-space: pre-wrap;" id="adm-task-desc"></div>
                  </div>
                  <div style="grid-column: span 2; display: none;" id="adm-task-solution-panel">
                    <span class="text-xs text-muted" style="text-transform:uppercase; font-weight:600; color:var(--success);">Solution / Action Taken</span>
                    <div style="white-space: pre-wrap; font-weight: 600; color:var(--success);" id="adm-task-solution"></div>
                  </div>
                </div>
              </div>
              
              <h4 style="font-size:14px; font-weight:700; margin-bottom:12px;">⏳ Tracking Logs History</h4>
              <div id="adm-task-timeline" style="display:flex; flex-direction:column; gap:12px;"></div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-secondary" onclick="document.getElementById('admin-task-detail-modal').classList.add('hidden')">Close</button>
            </div>
          </div>
        </div>

        <!-- Admin Task Create Modal -->
        <div class="modal-overlay hidden" id="adm-task-create-modal">
          <div class="modal modal-md">
            <div class="modal-header">
              <h3>➕ Create New Task (Admin)</h3>
              <button class="modal-close" onclick="document.getElementById('adm-task-create-modal').classList.add('hidden')">&#x2715;</button>
            </div>
            <div class="modal-body">
              <div class="form-group">
                <label class="form-label">Associated JMREF No <span class="required">*</span></label>
                <select id="adm-task-create-jmref" class="form-control">
                  <option value="">Select JMREF...</option>
                  ${jmrefOpts}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">Task Title <span class="required">*</span></label>
                <input type="text" id="adm-task-create-title" class="form-control" placeholder="Enter short task summary">
              </div>
              <div class="form-group">
                <label class="form-label">Task Description</label>
                <textarea id="adm-task-create-desc" class="form-control" rows="3" placeholder="Enter detailed task context or issue description"></textarea>
              </div>
              <div class="form-group">
                <label class="form-label">Assign To User <span class="required">*</span></label>
                <select id="adm-task-create-assign" class="form-control">
                  <option value="">Select user...</option>
                  ${userOpts}
                </select>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-secondary" onclick="document.getElementById('adm-task-create-modal').classList.add('hidden')">Cancel</button>
              <button class="btn btn-primary" onclick="AdminModule.createTask()">Create Task</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function viewTaskDetails(taskId) {
    const t = DB.Tasks.find(taskId);
    if (!t) return;
    
    document.getElementById('adm-task-title').textContent = t.title || '—';
    document.getElementById('adm-task-jmref').textContent = t.jmrefNo || '—';
    document.getElementById('adm-task-desc').textContent = t.taskDesc || '—';
    
    const solPanel = document.getElementById('adm-task-solution-panel');
    const solText = document.getElementById('adm-task-solution');
    if (t.solution) {
      solPanel.style.display = 'block';
      solText.textContent = t.solution;
    } else {
      solPanel.style.display = 'none';
    }
    
    const timelineEl = document.getElementById('adm-task-timeline');
    const statusPills = {
      pending: '<span class="badge badge-amber btn-xs">Pending</span>',
      in_progress: '<span class="badge badge-blue btn-xs">In Progress</span>',
      completed: '<span class="badge badge-green btn-xs">Completed</span>',
      cancelled: '<span class="badge badge-red btn-xs">Cancelled</span>'
    };
    
    if (timelineEl) {
      timelineEl.innerHTML = (t.history || []).map(h => `
        <div style="border-left: 2px solid var(--border); padding-left: 14px; position: relative; margin-bottom: 6px;">
          <div style="position: absolute; left: -6px; top: 4px; width: 10px; height: 10px; border-radius: 50%; background: var(--accent-blue);"></div>
          <div class="flex justify-between items-center flex-wrap gap-2">
            <div class="font-semibold" style="font-size: 13px;">${statusPills[h.status] || h.status}</div>
            <div class="text-xs text-muted">${h.date || ''} — by ${h.updatedBy || 'system'}</div>
          </div>
          <div class="text-sm text-muted mt-1" style="word-break: break-word;">${h.note || '—'}</div>
          ${h.solution ? `<div class="text-sm mt-1" style="color: var(--success); font-weight: 600;">🛠️ Solution: ${h.solution}</div>` : ''}
        </div>
      `).join('') || '<div class="text-muted text-center">No history logs recorded</div>';
    }
    
    document.getElementById('admin-task-detail-modal').classList.remove('hidden');
  }

  function openCreateTask() {
    document.getElementById('adm-task-create-jmref').value = '';
    document.getElementById('adm-task-create-title').value = '';
    document.getElementById('adm-task-create-desc').value = '';
    document.getElementById('adm-task-create-assign').value = '';
    document.getElementById('adm-task-create-modal').classList.remove('hidden');
  }

  function createTask() {
    const jmrefNo = document.getElementById('adm-task-create-jmref').value;
    const title = document.getElementById('adm-task-create-title').value.trim();
    const taskDesc = document.getElementById('adm-task-create-desc').value.trim();
    const assignedId = document.getElementById('adm-task-create-assign').value;

    if (!jmrefNo || !title || !assignedId) {
      showToast('Please fill all required fields (*)', 'error');
      return;
    }

    const assignedUser = DB.Users.find(assignedId);
    const session = Auth.getSession();
    const timestamp = new Date().toISOString();
    const initialHistory = [{
      status: 'pending',
      note: 'Task initialized & assigned to ' + (assignedUser ? assignedUser.name : 'unknown'),
      updatedBy: session ? session.name : 'system',
      date: timestamp.slice(0, 16).replace('T', ' '),
      createdAt: timestamp
    }];

    DB.Tasks.insert({
      jmrefNo,
      title,
      taskDesc,
      assignedTo: assignedId,
      assignedToName: assignedUser ? assignedUser.name : 'unknown',
      status: 'pending',
      solution: '',
      createdBy: session ? session.userId : 'system',
      createdByName: session ? session.name : 'system',
      createdAt: timestamp,
      updatedAt: timestamp,
      history: initialHistory
    });

    showToast('Task created successfully!', 'success');
    document.getElementById('adm-task-create-modal').classList.add('hidden');
    renderTab('tasks');
  }

  const MISMATCH_STAGE_LABELS = {
    production: 'Moulding',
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

  let _cachedMismatches = null;

  function renderStageMismatchCard(mismatchesList = null) {
    const mismatches = mismatchesList !== null
      ? mismatchesList
      : (_cachedMismatches !== null ? _cachedMismatches : (DB.Batches.findStageMismatches ? DB.Batches.findStageMismatches() : []));
    _cachedMismatches = mismatches;

    const count = mismatches.length;
    const rankMap = (DB.Batches && DB.Batches.STAGE_PROGRESSION_RANK) || {};
    const forwardCount = mismatches.filter(m => !m.isDowngrade && (rankMap[m.expectedStage] || 0) >= (rankMap[m.currentStage] || 0)).length;
    const rowsHtml = mismatches.map(m => {
      const b = m.batch;
      const lr = m.lastRecord || {};
      const curLabel = MISMATCH_STAGE_LABELS[m.currentStage] || m.currentStage || '—';
      const expLabel = MISMATCH_STAGE_LABELS[m.expectedStage] || m.expectedStage || '—';
      const moveDate = lr.date || (lr.createdAt ? lr.createdAt.slice(0, 10) : '—');
      const fromLabel = MISMATCH_STAGE_LABELS[lr.movedFrom || lr.stage] || lr.movedFrom || lr.stage || '—';
      const isDowngrade = Boolean(m.isDowngrade || ((rankMap[m.expectedStage] || 0) < (rankMap[m.currentStage] || 0)));
      return `
        <tr>
          <td class="font-semibold">${typeof App !== 'undefined' && App.formatBatchCell ? App.formatBatchCell(b.batchNo, b.internalBatchNo) : b.batchNo}</td>
          <td class="text-muted">${b.jmrefNo || '—'}</td>
          <td>${b.partNo || '—'}</td>
          <td><span class="badge badge-red">${curLabel}</span></td>
          <td><span class="badge ${isDowngrade ? 'badge-amber' : 'badge-green'}">${expLabel}${isDowngrade ? ' (Rework)' : ''}</span></td>
          <td class="text-xs text-muted">${fromLabel} ➔ ${expLabel} (${moveDate})</td>
          <td>
            <button class="btn btn-primary btn-xs" onclick="AdminModule.syncSingleBatchStage('${b.id}', '${m.expectedStage}')">✅ Sync</button>
          </td>
        </tr>
      `;
    }).join('');

    return `
      <div class="card animate-in mb-4" style="border: 1.5px solid ${count > 0 ? 'rgba(245, 158, 11, 0.5)' : 'var(--border)'};">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <h3 style="margin:0;">${count > 0 ? '⚠️ Active Stage vs Movement History Mismatches' : '✅ Active Stage Integrity Check'}</h3>
            ${count > 0
              ? `<span class="badge badge-amber font-bold">${count} Mismatched</span>`
              : `<span class="badge badge-green">All Synced</span>`}
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button id="admin-deep-scan-btn" class="btn btn-secondary btn-xs" onclick="AdminModule.deepScanStageMismatches()">🌐 Deep Cloud Scan (90 Days)</button>
            ${forwardCount > 0 ? `<button id="admin-sync-all-btn" class="btn btn-amber btn-xs font-bold" onclick="AdminModule.syncAllMismatchedStages()">🔄 Sync All (${forwardCount})</button>` : ''}
          </div>
        </div>
        ${count > 0 ? `
          <div class="table-responsive" style="max-height:360px; overflow-y:auto;">
            <table class="table">
              <thead>
                <tr>
                  <th>Batch No</th>
                  <th>JM Ref No</th>
                  <th>Part No</th>
                  <th>Active Stage (Current)</th>
                  <th>Latest Moved Stage</th>
                  <th>Last Movement</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        ` : `
          <div class="card-body" style="padding:12px 16px;">
            <p class="text-sm text-muted" style="margin:0;">All active batches currently match their latest recorded stage movement. Click <strong>Deep Cloud Scan</strong> to verify older records from Firestore.</p>
          </div>
        `}
      </div>
    `;
  }

  async function deepScanStageMismatches(silent = false) {
    const btn = document.getElementById('admin-deep-scan-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Scanning...'; }
    try {
      const mismatches = DB.Batches.deepScanStageMismatches
        ? await DB.Batches.deepScanStageMismatches(90)
        : (DB.Batches.findStageMismatches ? DB.Batches.findStageMismatches() : []);
      _cachedMismatches = mismatches;
      const container = document.getElementById('admin-stage-mismatch-container');
      if (container) container.innerHTML = renderStageMismatchCard(mismatches);
      if (!silent || mismatches.length > 0) {
        showToast(mismatches.length > 0 ? `Found ${mismatches.length} stage mismatch(es)` : 'No stage mismatches found!', mismatches.length > 0 ? 'warning' : 'success');
      }
    } catch (e) {
      console.error(e);
      if (!silent) showToast('Deep scan failed: ' + (e.message || e), 'error');
    }
  }

  async function syncSingleBatchStage(batchId, expectedStage) {
    try {
      const mismatches = _cachedMismatches || (DB.Batches.findStageMismatches ? DB.Batches.findStageMismatches() : []);
      const item = mismatches.find(m => m.batch.id === batchId);
      await DB.Batches.syncStageFromRecords(batchId, expectedStage, item ? item.lastRecord : null);
      if (DB.AuditLogs && DB.AuditLogs.log) {
        const session = typeof Auth !== 'undefined' ? Auth.getSession() : null;
        DB.AuditLogs.log('Stage Sync', 'admin', `Synced batch ${item?.batch?.batchNo || batchId} from ${item?.currentStage || '?'} to ${expectedStage}`, session?.username || 'admin');
      }
      _cachedMismatches = DB.Batches.findStageMismatches();
      const container = document.getElementById('admin-stage-mismatch-container');
      if (container) container.innerHTML = renderStageMismatchCard(_cachedMismatches);
      const searchInput = document.getElementById('admin-batch-search');
      filterAdminBatches(searchInput ? searchInput.value : '', false);
      showToast(`Batch synced to ${MISMATCH_STAGE_LABELS[expectedStage] || expectedStage}`, 'success');
    } catch (e) {
      console.error(e);
      showToast('Failed to sync batch stage: ' + (e.message || e), 'error');
    }
  }

  async function syncAllMismatchedStages() {
    if (DB.Batches && typeof DB.Batches.fetchMissingStageRecordsForActive === 'function') {
      await DB.Batches.fetchMissingStageRecordsForActive().catch(() => {});
    }
    const mismatches = (DB.Batches.findStageMismatches ? DB.Batches.findStageMismatches() : null) || _cachedMismatches || [];
    _cachedMismatches = mismatches;
    if (!mismatches.length) { showToast('No mismatches to sync', 'info'); return; }

    // Bulk Sync All only advances batches forward/laterally; explicit backward reworks must be reviewed individually
    const rankMap = DB.Batches.STAGE_PROGRESSION_RANK || {};
    const forwardMismatches = mismatches.filter(m => (rankMap[m.expectedStage] || 0) >= (rankMap[m.currentStage] || 0));
    const skippedBackward = mismatches.length - forwardMismatches.length;

    if (!forwardMismatches.length) {
      showToast(`Skipped ${skippedBackward} backward stage mismatch(es) to prevent accidental rollbacks. Review them individually.`, 'warning');
      return;
    }

    const confirmMsg = skippedBackward > 0
      ? `Sync ${forwardMismatches.length} forward batch(es) to their latest recorded stage? (${skippedBackward} backward item(s) will be skipped for safety)`
      : `Sync ${forwardMismatches.length} batch(es) to their latest recorded stage?`;
    if (!confirm(confirmMsg)) return;

    const btn = document.getElementById('admin-sync-all-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      let fixed = 0;
      for (const m of forwardMismatches) {
        await DB.Batches.syncStageFromRecords(m.batch.id, m.expectedStage, m.lastRecord);
        fixed++;
      }
      if (DB.AuditLogs && DB.AuditLogs.log) {
        const session = typeof Auth !== 'undefined' ? Auth.getSession() : null;
        DB.AuditLogs.log('Bulk Stage Sync', 'admin', `Synced ${fixed} forward mismatch(es); skipped ${skippedBackward} backward item(s)`, session?.username || 'admin');
      }
      _cachedMismatches = DB.Batches.findStageMismatches();
      const container = document.getElementById('admin-stage-mismatch-container');
      if (container) container.innerHTML = renderStageMismatchCard(_cachedMismatches);
      const searchInput = document.getElementById('admin-batch-search');
      filterAdminBatches(searchInput ? searchInput.value : '', false);
      showToast(`Successfully synced ${fixed} batch(es) to their latest stage!${skippedBackward > 0 ? ` (${skippedBackward} backward skipped)` : ''}`, 'success');
    } catch (e) {
      console.error(e);
      showToast('Bulk sync error: ' + (e.message || e), 'error');
    }
  }

  let _cachedSortedBatches = null;
  function getSortedBatches() {
    const batches = DB.Batches.all();
    if (_cachedSortedBatches && _cachedSortedBatches.length === batches.length) {
      return _cachedSortedBatches;
    }
    _cachedSortedBatches = [...batches].sort((a, b) => {
      const dateA = a.createdAt || '';
      const dateB = b.createdAt || '';
      return dateB > dateA ? 1 : (dateB < dateA ? -1 : 0);
    });
    return _cachedSortedBatches;
  }

  function batchesTab() {
    setTimeout(() => {
      const container = document.getElementById('admin-stage-mismatch-container');
      if (container && DB.Batches && DB.Batches.findStageMismatches) {
        _cachedMismatches = DB.Batches.findStageMismatches();
        container.innerHTML = renderStageMismatchCard(_cachedMismatches);
      }
    }, 50);

    return `
      <div id="admin-stage-mismatch-container">
        ${_cachedMismatches ? renderStageMismatchCard(_cachedMismatches) : '<div class="card card-body" style="padding:12px; font-size:12px; color:var(--text-muted);"><span class="spinner-sm"></span> Checking batch stage consistency...</div>'}
      </div>
      <div class="card animate-in">
        <div class="card-header">
          <h3>📦 Manage Batch Stages</h3>
        </div>
        <div class="card-body">
          <div class="form-group" style="display:flex; gap:8px; align-items:center; margin-bottom:16px; flex-wrap:wrap;">
            <input type="text" id="admin-batch-search" class="form-control" placeholder="Search by Batch No or JM Ref No..." oninput="AdminModule.filterAdminBatches(this.value)" style="flex:1; min-width:220px; margin-bottom:0;">
            <select id="admin-batch-status-filter" class="form-control" onchange="AdminModule.filterAdminBatches(document.getElementById('admin-batch-search')?.value, true)" style="max-width:180px; margin-bottom:0;">
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="missing">⚠️ Missing</option>
              <option value="completed">Completed (Store)</option>
              <option value="rejected">Rejected</option>
            </select>
            <button class="btn btn-secondary" onclick="Scanner.start('admin-batch-search', (val) => {
              const inp = document.getElementById('admin-batch-search');
              if (inp) {
                inp.value = val;
                AdminModule.filterAdminBatches(val);
              }
            })" style="padding: 4px 12px; display: flex; align-items: center; justify-content: center; height: 38px;" title="Scan QR Code">📷 Scan</button>
          </div>
          <div class="table-responsive">
            <table class="table">
              <thead>
                <tr>
                  <th>Batch Number</th>
                  <th>JM Ref No</th>
                  <th>Part No</th>
                  <th>Batch Status</th>
                  <th>Current Stage</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="admin-batch-table-body">
                ${renderAdminBatchRows('')}
              </tbody>
            </table>
          </div>
          <div id="admin-batch-pagination"></div>
        </div>
      </div>
    `;
  }

  const ADMIN_STAGES = {
    production: 'Moulding',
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
  const ADMIN_STAGE_ENTRIES = Object.entries(ADMIN_STAGES);

  function renderAdminBatchRows(query) {
    const sortedBatches = getSortedBatches();
    const statusFilter = document.getElementById('admin-batch-status-filter')?.value || '';
    const qLower = (query || '').toLowerCase().trim();
    let filtered = sortedBatches;
    
    if (qLower) {
      filtered = filtered.filter(b => 
        (b.batchNo && b.batchNo.toLowerCase().includes(qLower)) ||
        (b.jmrefNo && b.jmrefNo.toLowerCase().includes(qLower)) ||
        (b.partNo && b.partNo.toLowerCase().includes(qLower))
      );
    }

    if (statusFilter) {
      filtered = filtered.filter(b => b.status === statusFilter);
    }

    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (batchCurrentPage > totalPages) batchCurrentPage = totalPages;
    if (batchCurrentPage < 1) batchCurrentPage = 1;

    const startIdx = (batchCurrentPage - 1) * itemsPerPage;
    const endIdx = startIdx + itemsPerPage;
    const pageItems = filtered.slice(startIdx, endIdx);

    setTimeout(() => {
      const pagEl = document.getElementById('admin-batch-pagination');
      if (pagEl) {
        if (totalPages > 1) {
          pagEl.innerHTML = `
            <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover); border-radius: 0 0 var(--radius-md) var(--radius-md); margin-top: 16px;">
              <div class="text-sm text-muted">
                Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
              </div>
              <div class="flex gap-2">
                <button class="btn btn-secondary btn-xs" onclick="AdminModule.changeBatchPage(${batchCurrentPage - 1})" ${batchCurrentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
                <span class="text-sm font-semibold flex items-center px-2">Page ${batchCurrentPage} of ${totalPages}</span>
                <button class="btn btn-secondary btn-xs" onclick="AdminModule.changeBatchPage(${batchCurrentPage + 1})" ${batchCurrentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
              </div>
            </div>
          `;
        } else {
          pagEl.innerHTML = '';
        }
      }
    }, 0);

    if (pageItems.length === 0) {
      return `<tr><td colspan="6" style="text-align:center;" class="text-muted">No batches found</td></tr>`;
    }

    return pageItems.map(b => {
      const options = ADMIN_STAGE_ENTRIES.map(([val, label]) => {
        const selected = b.currentStage === val ? 'selected' : '';
        return `<option value="${val}" ${selected}>${label}</option>`;
      }).join('');

      let statusBadge = '<span class="badge badge-green font-bold">Active</span>';
      if (b.status === 'missing') {
        statusBadge = '<span class="badge badge-red font-bold">⚠️ Missing</span>';
      } else if (b.status === 'completed') {
        statusBadge = '<span class="badge badge-blue">Completed</span>';
      } else if (b.status === 'rejected') {
        statusBadge = '<span class="badge badge-gray">Rejected</span>';
      }

      return `
        <tr>
          <td class="font-semibold">${b.batchNo || 'N/A'}</td>
          <td class="text-muted">${b.jmrefNo || 'N/A'}</td>
          <td>${b.partNo || 'N/A'}</td>
          <td>${statusBadge}</td>
          <td>
            <select id="admin-stage-select-${b.id}" class="form-control form-control-sm" style="padding:4px 8px; font-size:12px; max-width:200px;">
              ${options}
            </select>
          </td>
          <td>
            <button class="btn btn-primary btn-xs" onclick="AdminModule.saveBatchStage('${b.id}')">💾 Save</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  let _batchFilterTimer = null;
  let _cloudSearchTimer = null;
  function filterAdminBatches(query, resetPage = true) {
    if (resetPage) {
      batchCurrentPage = 1;
      if (_batchFilterTimer) clearTimeout(_batchFilterTimer);
      _batchFilterTimer = setTimeout(() => {
        const tbody = document.getElementById('admin-batch-table-body');
        if (tbody) {
          tbody.innerHTML = renderAdminBatchRows(query);
        }
      }, 150);

      const qTrim = (query || '').trim();
      if (qTrim.length >= 3 && typeof DB !== 'undefined' && DB.Batches && DB.Batches.searchCloud) {
        if (_cloudSearchTimer) clearTimeout(_cloudSearchTimer);
        _cloudSearchTimer = setTimeout(async () => {
          const results = await DB.Batches.searchCloud(qTrim);
          if (results && results.length) {
            const currentInp = document.getElementById('admin-batch-search');
            if (currentInp && currentInp.value.trim().toLowerCase() === qTrim.toLowerCase()) {
              const tbody = document.getElementById('admin-batch-table-body');
              if (tbody) {
                tbody.innerHTML = renderAdminBatchRows(qTrim);
              }
            }
          }
        }, 350);
      }
    } else {
      const tbody = document.getElementById('admin-batch-table-body');
      if (tbody) {
        tbody.innerHTML = renderAdminBatchRows(query);
      }
    }
  }

  function refreshBatchTable() {
    const tbody = document.getElementById('admin-batch-table-body');
    if (tbody) {
      const searchInput = document.getElementById('admin-batch-search');
      tbody.innerHTML = renderAdminBatchRows(searchInput ? searchInput.value : '');
    }
  }

  function changeBatchPage(page) {
    batchCurrentPage = page;
    const searchInput = document.getElementById('admin-batch-search');
    filterAdminBatches(searchInput ? searchInput.value : '', false);
  }

  async function saveBatchStage(batchId) {
    const select = document.getElementById(`admin-stage-select-${batchId}`);
    if (!select) return;
    const newStage = select.value;
    
    const batch = DB.Batches.find(batchId);
    if (!batch) {
      showToast('Batch not found', 'error');
      return;
    }
    
    const status = newStage === 'store' ? 'completed' : 'active';
    const oldStage = batch.currentStage;
    
    try {
      if (oldStage !== newStage) {
        // Find historical quantity for newStage
        const recs = DB.StageRecords.byBatch(batchId);
        const sorted = [...recs].sort((x, y) => (x.createdAt || x.date || '').localeCompare(y.createdAt || y.date || ''));
        
        let targetQty = null;
        
        // 1. Try finding latest record where movedTo === newStage
        const entryRecs = sorted.filter(r => r.movedTo === newStage);
        if (entryRecs.length > 0) {
          const latestEntry = entryRecs[entryRecs.length - 1];
          targetQty = latestEntry.isRecheck ? (latestEntry.recheckQty ?? latestEntry.outputQty) : latestEntry.outputQty;
        }
        
        // 2. Try finding latest record where stage === newStage
        if (targetQty === null) {
          const exitRecs = sorted.filter(r => r.stage === newStage);
          if (exitRecs.length > 0) {
            const latestExit = exitRecs[exitRecs.length - 1];
            targetQty = latestExit.inputQty;
          }
        }
        
        // 3. Fallback to batch initialQty or current output qty
        if (targetQty === null) {
          if (sorted.length > 0) {
            const latest = sorted[sorted.length - 1];
            targetQty = Number(latest.outputQty) || batch.initialQty || 0;
          } else {
            targetQty = batch.initialQty || 0;
          }
        }

        const session = typeof Auth !== 'undefined' ? Auth.getSession() : null;
        const dateStr = new Date().toISOString().slice(0, 10);

        await DB.commitBatchAsync([
          {
            type: 'insert',
            table: 'stageRecords',
            record: {
              batchId: batchId,
              stage: oldStage,
              inputQty: targetQty,
              outputQty: targetQty,
              lossQty: 0,
              movedFrom: oldStage,
              movedTo: newStage,
              date: dateStr,
              recordedBy: session?.userId,
              notes: `changed via batch by admin`
            }
          },
          {
            type: 'update',
            table: 'batches',
            id: batchId,
            expectedStage: oldStage,
            changes: {
              currentStage: newStage,
              status: status,
              remainingQty: targetQty
            }
          }
        ]);
      } else {
        await DB.Batches.updateAsync(batchId, { currentStage: newStage, status: status });
      }
      showToast('Batch stage updated successfully', 'success');
      refreshBatchTable();
    } catch (e) {
      console.error(e);
      showToast('Failed to update stage: ' + e.message, 'error');
    }
  }

  let auditSearch = '';
  let auditCategoryFilter = '';

  function auditLogsTab() {
    let logs = DB.AuditLogs.all();
    if (auditCategoryFilter) {
      logs = logs.filter(l => l.category === auditCategoryFilter);
    }
    if (auditSearch) {
      const q = auditSearch.toLowerCase();
      logs = logs.filter(l => (l.username||'').toLowerCase().includes(q) || (l.action||'').toLowerCase().includes(q) || (l.details||'').toLowerCase().includes(q));
    }

    const rows = logs.map(l => `
      <tr>
        <td class="text-sm font-semibold">${l.timestamp ? l.timestamp.replace('T', ' ').slice(0, 19) : '—'}</td>
        <td class="font-semibold text-blue">${l.username || 'system'}</td>
        <td><span class="badge badge-teal">${l.action}</span></td>
        <td><span class="badge badge-secondary">${l.category}</span></td>
        <td class="text-sm">${l.details || '—'}</td>
      </tr>
    `).join('');

    return `
      <div class="card animate-in">
        <div class="card-header" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
          <h3>🛡️ System Audit Logs</h3>
          <div style="display:flex; align-items:center; gap:8px;">
            <select class="form-control form-control-sm" style="max-width:150px;" onchange="AdminModule.filterAuditCategory(this.value)">
              <option value="" ${auditCategoryFilter===''?'selected':''}>All Categories</option>
              <option value="security" ${auditCategoryFilter==='security'?'selected':''}>Security</option>
              <option value="user_mgmt" ${auditCategoryFilter==='user_mgmt'?'selected':''}>User Mgmt</option>
              <option value="system" ${auditCategoryFilter==='system'?'selected':''}>System</option>
            </select>
            <div class="search-input" style="max-width: 220px; margin: 0;">
              <span class="search-icon">&#128269;</span>
              <input type="text" class="form-control form-control-sm" placeholder="Search logs..." value="${auditSearch}" oninput="AdminModule.filterAuditSearch(this.value)">
            </div>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Date &amp; Time</th><th>User</th><th>Action</th><th>Category</th><th>Details</th></tr>
            </thead>
            <tbody>${rows || '<tr><td colspan="5" class="text-center text-muted" style="padding:24px;">No audit logs found</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function filterAuditCategory(val) {
    auditCategoryFilter = val;
    renderTab('audit');
  }

  function filterAuditSearch(val) {
    auditSearch = val;
    renderTab('audit');
  }

  async function syncMissingBatchesStatus() {
    if (typeof StockAuditModule !== 'undefined' && typeof StockAuditModule.syncMissingBatchesStatus === 'function') {
      await StockAuditModule.syncMissingBatchesStatus();
      filterAdminBatches(document.getElementById('admin-batch-search')?.value || '', false);
    } else {
      showToast('Stock Audit Module not loaded', 'error');
    }
  }

  return { render, openAddUser, editUser, saveUser, toggleUser, onRoleChange, toggleCategoryPerms, toggleAllPerms, openAddSub, editSub, saveSub, toggleSub, openAddVendor, editVendor, saveVendor, toggleVendor, openAddOp, editOp, saveOp, toggleOp, openAddInspector, editInspector, saveInspector, toggleInspector, clearTransactionData, toggleDatabaseMode, triggerBackupExport, triggerBackupImport, triggerBackupImportLive, viewTaskDetails, openCreateTask, createTask, filterAdminBatches, refreshBatchTable, saveBatchStage, changeBatchPage, deepScanStageMismatches, syncSingleBatchStage, syncAllMismatchedStages, filterAuditCategory, filterAuditSearch, getAuditProdAgeConfig, saveAuditProdAgeConfig, saveAuditProdAgeConfigFromUi, syncMissingBatchesStatus };
})();

