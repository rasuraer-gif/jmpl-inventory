// ============================================================
// stock-audit.js — JMPL Inventory Tracking System
// Monthly Physical Stock Taking, Barcode Scanning & Audit Module
// ============================================================
/* global DB, Auth, App, showToast, formatDate, formatNum, STAGE_LABELS, XLSX, Scanner */

const StockAuditModule = (() => {
  let activeTab = 'scanner'; // 'scanner' | 'verified' | 'missing' | 'sessions'
  let currentSessionId = null;
  let sessionHistoryFilter = 'all'; // 'all' | 'my' | 'active'
  let verifiedSearch = '';
  let verifiedStatusFilter = '';
  let missingSearch = '';
  let missingStageFilter = '';
  let lastScannedBatch = null;
  
  let verifiedCurrentPage = 1;
  let missingCurrentPage = 1;
  const itemsPerPage = 50;

  let rapidScanMode = false;
  let pinnedRackLocation = '';
  let pinnedAuditingStage = 'auto'; // 'auto' | any stage key like 'store', 'visual', etc.
  let cachedExpectedBatchesBySession = {}; // Cache expected batches & metrics per session for sub-millisecond refresh
  let missingCrossFilter = 'all'; // 'all' | 'actual_missing' | 'validated_other' | 'stage_mismatch'
  let selectedLineageBatchId = null;
  let isFetchingCrossAuditRecords = false;
  let currentRealignmentSessionId = null;
  let selectedRealignmentRecordIds = new Set();

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ── User Session Helpers ────────────────────────────────────
  function getCurrentUser() {
    return (typeof Auth !== 'undefined' && Auth.getSession) ? Auth.getSession() : null;
  }

  function getCurrentUserKey() {
    const u = getCurrentUser();
    if (!u) return 'default';
    return u.userId || u.username || 'default';
  }

  function isUserSession(s) {
    if (!s) return false;
    const u = getCurrentUser();
    if (!u) return false;
    const uid = u.userId || u.id;
    const uname = (u.username || '').toLowerCase();
    const fullName = (u.name || '').toLowerCase();
    if (uid && s.userId && s.userId === uid) return true;
    if (uname && s.createdBy && s.createdBy.toLowerCase() === uname) return true;
    if (fullName && s.auditorName && s.auditorName.toLowerCase() === fullName) return true;
    if (uname && s.auditorName && s.auditorName.toLowerCase() === uname) return true;
    return false;
  }

  function toggleRapidScan(val) {
    rapidScanMode = Boolean(val);
    showToast(rapidScanMode ? '⚡ Rapid Scan / Auto-Verify Mode Enabled' : 'Standard Verification Mode Enabled', 'info');
    render();
  }

  function updatePinnedRack(val) {
    pinnedRackLocation = String(val || '').trim();
  }

  function updateAuditingStage(val) {
    pinnedAuditingStage = String(val || 'auto').trim();
  }

  // ── Audio Feedback Utility ─────────────────────────────────
  function playAudioTone(type = 'success') {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (type === 'success') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime); // A5
        osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.15); // E6
        gain.gain.setValueAtTime(0.3, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.01, ctx.currentTime + 0.2);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.2);
      } else if (type === 'warning') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        osc.frequency.setValueAtTime(330, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.4, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.01, ctx.currentTime + 0.3);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.3);
      } else if (type === 'error') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(220, ctx.currentTime);
        osc.frequency.setValueAtTime(180, ctx.currentTime + 0.2);
        gain.gain.setValueAtTime(0.4, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.01, ctx.currentTime + 0.35);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.35);
      }
    } catch (e) {
      // AudioContext not allowed or unsupported
    }
  }

  // ── Production Date Aging Configuration & Age Calculation ──
  function getAuditProdAgeConfig() {
    try {
      if (typeof AdminModule !== 'undefined' && typeof AdminModule.getAuditProdAgeConfig === 'function') {
        return AdminModule.getAuditProdAgeConfig();
      }
      const raw = localStorage.getItem('jmpl_audit_prod_age_config');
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
      console.warn('Failed to load audit prod age config', e);
    }
    return {
      enabled: true,
      thresholdDays: 30,
      mode: 'exceed_only',
      soundAlert: true
    };
  }

  function getBatchProductionAge(batch, customThreshold) {
    const config = getAuditProdAgeConfig();
    const thresholdDays = customThreshold != null ? Number(customThreshold) : config.thresholdDays;
    if (!batch) {
      return { ageDays: 0, prodDateStr: '', formattedDate: '—', isOverThreshold: false, thresholdDays };
    }

    const rawDate = batch.productionDate || batch.createdAt || '';
    const dateStr = String(rawDate).slice(0, 10);
    if (!dateStr || isNaN(new Date(dateStr).getTime())) {
      return { ageDays: 0, prodDateStr: '', formattedDate: 'Not specified', isOverThreshold: false, thresholdDays };
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const pDate = new Date(dateStr);
    pDate.setHours(0, 0, 0, 0);
    const diffTime = today.getTime() - pDate.getTime();
    const ageDays = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
    const isOverThreshold = ageDays >= Number(thresholdDays);

    let formattedDate = dateStr;
    try {
      if (typeof formatDate === 'function') {
        formattedDate = formatDate(dateStr);
      }
    } catch (e) {}

    return {
      ageDays,
      prodDateStr: dateStr,
      formattedDate,
      isOverThreshold,
      thresholdDays
    };
  }

  // ── Get Active or Selected Session (User-Based Persistence) ─
  function getActiveSession() {
    const sessions = DB.AuditSessions.all();
    if (sessions.length === 0) {
      currentSessionId = null;
      return null;
    }

    // 1. If currently in-memory selected session is still valid, return it
    if (currentSessionId) {
      const s = sessions.find(x => x.id === currentSessionId);
      if (s) return s;
    }

    const userKey = getCurrentUserKey();

    // 2. Check localStorage for this user's explicitly selected session
    try {
      const savedId = localStorage.getItem(`jmpl_audit_active_session_${userKey}`);
      if (savedId) {
        const saved = sessions.find(x => x.id === savedId);
        if (saved) {
          currentSessionId = saved.id;
          return saved;
        }
      }
    } catch (e) {}

    // 3. Prioritize this user's active in_progress session
    const myInProgress = sessions.filter(s => s.status === 'in_progress' && isUserSession(s))
      .sort((a, b) => (b.startedAt || b.createdAt || b.date || b.id || '').localeCompare(a.startedAt || a.createdAt || a.date || a.id || ''));
    if (myInProgress.length > 0) {
      currentSessionId = myInProgress[0].id;
      try { localStorage.setItem(`jmpl_audit_active_session_${userKey}`, currentSessionId); } catch (e) {}
      return myInProgress[0];
    }

    // 4. Any other in_progress session
    const anyInProgress = sessions.filter(x => x.status === 'in_progress')
      .sort((a, b) => (b.startedAt || b.createdAt || b.date || b.id || '').localeCompare(a.startedAt || a.createdAt || a.date || a.id || ''));
    if (anyInProgress.length > 0) {
      currentSessionId = anyInProgress[0].id;
      try { localStorage.setItem(`jmpl_audit_active_session_${userKey}`, currentSessionId); } catch (e) {}
      return anyInProgress[0];
    }

    // 5. Fallback to latest overall session
    const sorted = [...sessions].sort((a, b) => (b.startedAt || b.createdAt || b.date || b.id || '').localeCompare(a.startedAt || a.createdAt || a.date || a.id || ''));
    currentSessionId = sorted[0].id;
    try { localStorage.setItem(`jmpl_audit_active_session_${userKey}`, currentSessionId); } catch (e) {}
    return sorted[0];
  }

  // ── Snapshot Serialization & Size Estimation Helpers ───────
  function getUtf8ByteLength(str) {
    if (!str) return 0;
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(String(str)).length;
    }
    return unescape(encodeURIComponent(String(str))).length;
  }

  function estimateFirestoreBytes(val) {
    if (val === null || val === undefined || typeof val === 'boolean') return 1;
    if (typeof val === 'number') return 8;
    if (typeof val === 'string') return getUtf8ByteLength(val) + 1;
    if (val instanceof Date) return 8;
    if (Array.isArray(val)) {
      let total = 0;
      for (let i = 0; i < val.length; i++) {
        total += estimateFirestoreBytes(val[i]);
      }
      return total;
    }
    if (typeof val === 'object') {
      let total = 32;
      const keys = Object.keys(val);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        total += getUtf8ByteLength(k) + 1 + estimateFirestoreBytes(val[k]);
      }
      return total;
    }
    return getUtf8ByteLength(String(val)) + 1;
  }

  function encodeSnapshotCompact(list) {
    return JSON.stringify((list || []).map(b => [
      b.id || '',
      b.batchNo || '',
      b.jmrefNo || '',
      b.partNo || '',
      b.currentStage || '',
      b.status || 'active',
      Number(b.initialQty) || 0,
      Number(b.expectedQty) || 0,
      b.productionDate || '',
      b.internalBatchNo != null ? b.internalBatchNo : null
    ]));
  }

  function decodeSnapshotCompact(raw) {
    if (Array.isArray(raw)) return raw;
    if (typeof raw !== 'string' || !raw.trim()) return [];
    try {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.map(row => Array.isArray(row) ? {
        id: row[0] || '',
        batchNo: row[1] || '',
        jmrefNo: row[2] || '',
        partNo: row[3] || '',
        currentStage: row[4] || '',
        status: row[5] || 'active',
        initialQty: Number(row[6]) || 0,
        expectedQty: Number(row[7]) || 0,
        productionDate: row[8] || '',
        internalBatchNo: row[9] != null ? row[9] : null
      } : row).filter(Boolean);
    } catch (e) {
      console.warn('Failed to decode compact audit snapshot:', e);
      return [];
    }
  }

  function getSessionSnapshotExpected(session) {
    if (!session) return [];
    if (typeof session.snapshotExpectedCompact === 'string' && session.snapshotExpectedCompact.trim()) {
      const decoded = decodeSnapshotCompact(session.snapshotExpectedCompact);
      if (decoded.length > 0) return decoded;
    }
    return Array.isArray(session.snapshotExpectedBatches) ? session.snapshotExpectedBatches : [];
  }

  function getSessionSnapshotMissing(session) {
    if (!session) return [];
    if (typeof session.snapshotMissingCompact === 'string' && session.snapshotMissingCompact.trim()) {
      const decoded = decodeSnapshotCompact(session.snapshotMissingCompact);
      if (decoded.length > 0) return decoded;
    }
    if (typeof session.snapshotMissingIdsCompact === 'string' && session.snapshotMissingIdsCompact.trim()) {
      try {
        const idsArr = JSON.parse(session.snapshotMissingIdsCompact);
        if (Array.isArray(idsArr)) {
          const idSet = new Set(idsArr);
          const exp = getSessionSnapshotExpected(session);
          if (exp.length > 0) {
            return exp.filter(b => b && idSet.has(b.id));
          }
        }
      } catch (e) {
        console.warn('Failed to decode compact missing IDs:', e);
      }
    }
    return Array.isArray(session.snapshotMissingList) ? session.snapshotMissingList : [];
  }

  function normalizeAuditDateStr(raw) {
    if (!raw) return '';
    const s = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const dmy = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
    return '';
  }

  function isExcludedAuditBatch(b, isVerified) {
    if (!b) return true;
    if (isVerified) return false;
    if (b.isArchived) return true;
    if (b.status === 'rejected' || b.status === 'missing') return true;
    const bNo = String(b.batchNo || '').toUpperCase();
    if (bNo.includes('STK-ADJ') || bNo.includes('STK_ADJ') || bNo.includes('STKADJ')) return true;
    if (b.notes && (b.notes.includes('Closed via stock') || b.notes.includes('Zeroed via stock') || b.notes.includes('zeroing'))) return true;
    if ((b.status === 'completed' || b.currentStage === 'store') && b.remainingQty !== undefined && b.remainingQty !== null && Number(b.remainingQty) <= 0) {
      return true;
    }
    return false;
  }

  // ── Calculate Expected Quantity for a Batch (Optimized) ────
  function getBatchExpectedQty(batch, stageRecsMap) {
    if (!batch) return 0;
    if (batch.expectedQty != null) return Math.max(0, Number(batch.expectedQty) || 0);

    // Use indexed map if provided, otherwise fetch stage records once
    let stageRecs = null;
    if (stageRecsMap && stageRecsMap[batch.id]) {
      stageRecs = stageRecsMap[batch.id];
    } else if (typeof DB !== 'undefined' && DB.StageRecords) {
      stageRecs = DB.StageRecords.byBatch
        ? DB.StageRecords.byBatch(batch.id)
        : DB.StageRecords.all().filter(r => r.batchId === batch.id);
    }

    if (batch.status === 'completed' || batch.currentStage === 'store') {
      if (batch.notes && (batch.notes.includes('Closed via stock') || batch.notes.includes('Zeroed via stock') || batch.notes.includes('zeroing'))) {
        return 0;
      }
      // Primary source for Store batches: remainingQty (already reflects sales/dispatch FIFO deductions)
      if (batch.remainingQty !== undefined && batch.remainingQty !== null) {
        return Math.max(0, Number(batch.remainingQty) || 0);
      }
      if (stageRecs && stageRecs.length > 0) {
        const movedToStore = stageRecs.filter(r => r.movedTo === 'store' || r.toStage === 'store');
        if (movedToStore.length > 0) {
          const lastMove = movedToStore[movedToStore.length - 1];
          const q = lastMove.outputQty != null ? Number(lastMove.outputQty) : Number(lastMove.inputQty);
          if (Number.isFinite(q)) return Math.max(0, q);
        }
        const storeRecs = stageRecs.filter(r => r.stage === 'store');
        if (storeRecs.length > 0) {
          const lastStore = storeRecs[storeRecs.length - 1];
          const q = lastStore.inputQty != null ? Number(lastStore.inputQty) : Number(lastStore.outputQty);
          if (Number.isFinite(q)) return Math.max(0, q);
        }
      }
      if (batch.currentQty !== undefined && batch.currentQty !== null) {
        return Math.max(0, Number(batch.currentQty) || 0);
      }
      return Number(batch.initialQty) || 0;
    }

    // In-process stages: find incoming qty to currentStage
    if (batch.currentStage === 'production') {
      return Number(batch.currentQty != null ? batch.currentQty : batch.initialQty) || 0;
    }

    if (stageRecs && stageRecs.length > 0) {
      const incoming = stageRecs.filter(r => r.movedTo === batch.currentStage || r.toStage === batch.currentStage);
      if (incoming.length > 0) {
        const last = incoming[incoming.length - 1];
        return last.isRecheck ? (Number(last.recheckQty) || 0) : (Number(last.outputQty) || 0);
      }
    }

    if (batch.currentQty !== undefined && batch.currentQty !== null) {
      return Math.max(0, Number(batch.currentQty) || 0);
    }
    return Number(batch.initialQty) || 0;
  }

  // ── Calculate Expected In-Scope Batches for a Session ─────
  function isBatchInSessionScope(b, scope, sessionRecord) {
    if (!b) return false;
    if (scope === 'all') {
      return !!sessionRecord || b.status === 'active' || b.currentStage === 'store' || b.status === 'completed';
    }
    if (sessionRecord && sessionRecord.expectedStage) {
      return sessionRecord.expectedStage === scope;
    }
    if (scope === 'store') {
      return b.currentStage === 'store' || b.status === 'completed';
    }
    return b.currentStage === scope && b.status === 'active';
  }

  function getSessionExpectedBatches(session) {
    if (!session) return [];

    const scope = session.stageScope || 'all';
    const records = DB.AuditRecords.bySession(session.id);
    const recByBatchId = new Map();
    const recByBatchNo = new Map();
    records.forEach(r => {
      if (r.batchId) recByBatchId.set(r.batchId, r);
      const clean = (r.batchNo || '').trim().toLowerCase();
      if (clean) recByBatchNo.set(clean, r);
    });

    // 1. If closed/finalized session has a frozen snapshot, return in-scope entries from the frozen snapshot
    const frozenSnapshot = session.status === 'completed' ? getSessionSnapshotExpected(session) : [];
    if (session.status === 'completed' && frozenSnapshot.length > 0) {
      if (scope === 'all') return frozenSnapshot;
      return frozenSnapshot.filter(b => {
        if (!b) return false;
        const clean = (b.batchNo || '').trim().toLowerCase();
        const rec = recByBatchId.get(b.id) || (clean ? recByBatchNo.get(clean) : null);
        return isBatchInSessionScope(b, scope, rec);
      });
    }

    const allBatches = DB.Batches.all();
    const cutoff = session.completedAt || null;
    const cutoffDate = normalizeAuditDateStr(cutoff || session.startedAt);

    return allBatches.filter(b => {
      if (!b) return false;

      const clean = (b.batchNo || '').trim().toLowerCase();
      const rec = recByBatchId.get(b.id) || (clean ? recByBatchNo.get(clean) : null);
      const isVerified = !!rec;

      // Filter archived, rejected, missing, STK-ADJ, and 0-remaining Store batches unless verified in this session
      if (isExcludedAuditBatch(b, isVerified)) return false;

      const prodDate = normalizeAuditDateStr(b.productionDate);

      // If session is completed, strictly exclude any new batches created after completedAt
      if (!isVerified && session.status === 'completed' && cutoff) {
        if (b.createdAt && b.createdAt > cutoff) return false;
        if (prodDate && cutoffDate && prodDate > cutoffDate) return false;
      }

      // If session is in progress, exclude batches produced after the audit date unless verified in-scope
      if (!isVerified && session.status === 'in_progress' && session.startedAt && cutoffDate) {
        if (prodDate && prodDate > cutoffDate) return false;
      }

      return isBatchInSessionScope(b, scope, rec);
    });
  }

  function formatAuditProgressText(session, metrics) {
    const scope = (session && session.stageScope) || 'all';
    const inStageVerified = metrics.inScopeVerified != null
      ? metrics.inScopeVerified
      : Math.max(0, Number(metrics.expectedBatches || 0) - Number(metrics.missingBatches || 0));
    const extraOutOfStage = (scope !== 'all' && metrics.verifiedBatches > inStageVerified)
      ? ` (+${metrics.verifiedBatches - inStageVerified} other stage)`
      : '';
    return `${scope === 'all' ? metrics.verifiedBatches : inStageVerified} of ${metrics.expectedBatches} Batches Verified (${metrics.pctComplete}%)${extraOutOfStage}`;
  }

  // ── Compute Audit Stats for Active Session (High Performance O(1) Cache) ──
  function getSessionMetrics(session, forceRecompute = false) {
    if (!session) return { expectedBatches: 0, expectedQty: 0, verifiedBatches: 0, verifiedQty: 0, exactMatches: 0, varianceBatches: 0, stageMismatches: 0, missingBatches: 0, missingQty: 0, netVarianceQty: 0, netVarianceValue: 0, pctComplete: 0, missingList: [] };

    // If session is completed and has recorded metrics, return them directly unless forcing recompute
    if (session.status === 'completed' && session.metrics && !forceRecompute) {
      const snapMissing = getSessionSnapshotMissing(session);
      const mSnap = {
        ...session.metrics,
        missingList: snapMissing.length > 0 ? snapMissing : (session.metrics.missingList || [])
      };
      const snapExp = getSessionSnapshotExpected(session);
      if ((session.stageScope || 'all') !== 'all' && snapExp.length > 0) {
        const scopedExp = getSessionExpectedBatches(session);
        mSnap.expectedBatches = scopedExp.length;
        mSnap.expectedQty = scopedExp.reduce((s, b) => s + Number(b.expectedQty != null ? b.expectedQty : (b.initialQty || 0)), 0);
        const inScopeVerified = Math.max(0, mSnap.expectedBatches - Number(mSnap.missingBatches || 0));
        mSnap.inScopeVerified = inScopeVerified;
        mSnap.pctComplete = Math.min(100, Math.round((inScopeVerified / (mSnap.expectedBatches || 1)) * 100));
      }
      return mSnap;
    }

    const allBatches = DB.Batches.all();
    const records = DB.AuditRecords.bySession(session.id);
    const allStageRecs = DB.StageRecords.all();
    const cacheSig = `${allBatches.length}|${records.length}|${allStageRecs.length}|${session.updatedAt || ''}|${session.startedAt || ''}|${session.stageScope || 'all'}`;

    let sessionCache = cachedExpectedBatchesBySession[session.id];
    if (sessionCache && sessionCache.metrics && sessionCache.sig === cacheSig && !forceRecompute) {
      return sessionCache.metrics;
    }

    // Index StageRecords by batchId once
    const stageRecsMap = {};
    for (let i = 0; i < allStageRecs.length; i++) {
      const r = allStageRecs[i];
      if (r.batchId) {
        if (!stageRecsMap[r.batchId]) stageRecsMap[r.batchId] = [];
        stageRecsMap[r.batchId].push(r);
      }
    }

    const expectedBatches = getSessionExpectedBatches(session);
    let expectedQty = 0;
    const batchQtyMap = {};
    for (let i = 0; i < expectedBatches.length; i++) {
      const b = expectedBatches[i];
      const qty = (b.expectedQty != null) ? Number(b.expectedQty) : getBatchExpectedQty(b, stageRecsMap);
      expectedQty += qty;
      batchQtyMap[b.id] = qty;
    }

    const verifiedBatchIds = new Set(records.map(r => r.batchId).filter(Boolean));
    const verifiedBatchNos = new Set(records.map(r => (r.batchNo || '').trim().toLowerCase()));

    const verifiedBatches = records.length;
    let verifiedQty = 0;
    let exactMatches = 0;
    let varianceBatches = 0;
    let stageMismatches = 0;
    let netVarianceQty = 0;
    let netVarianceValue = 0;

    const masterMap = {};
    DB.Master.all().forEach(m => { masterMap[m.jmrefNo] = m; });

    records.forEach(r => {
      verifiedQty += Number(r.countedQty || 0);
      const diff = Number(r.varianceQty || 0);
      netVarianceQty += diff;
      const part = masterMap[r.jmrefNo] || {};
      const unitPrice = Number(part.salePrice || part.standardCost || 0);
      netVarianceValue += (diff * unitPrice);

      if (r.verificationStatus === 'verified_match') exactMatches++;
      else if (r.verificationStatus === 'verified_variance') varianceBatches++;
      else if (r.verificationStatus === 'stage_mismatch') stageMismatches++;
    });

    // Missing batches list:
    let missingList = [];
    const frozenMissing = session.status === 'completed' ? getSessionSnapshotMissing(session) : [];
    if (session.status === 'completed' && frozenMissing.length > 0 && !forceRecompute) {
      missingList = frozenMissing;
    } else {
      missingList = expectedBatches.filter(b => !verifiedBatchIds.has(b.id) && !verifiedBatchNos.has((b.batchNo || '').trim().toLowerCase()));
    }

    const missingBatches = missingList.length;
    let missingQty = 0;
    for (let i = 0; i < missingList.length; i++) {
      const mItem = missingList[i];
      const mid = mItem.id;
      const q = (mItem.expectedQty != null) ? Number(mItem.expectedQty) : (batchQtyMap[mid] != null ? batchQtyMap[mid] : getBatchExpectedQty(mItem, stageRecsMap));
      missingQty += q;
    }

    const totalTarget = expectedBatches.length || 1;
    const inScopeVerified = Math.max(0, expectedBatches.length - missingBatches);
    const pctComplete = Math.min(100, Math.round((inScopeVerified / totalTarget) * 100));

    const metrics = {
      expectedBatches: expectedBatches.length,
      expectedQty,
      verifiedBatches,
      verifiedQty,
      exactMatches,
      varianceBatches,
      stageMismatches,
      missingBatches,
      missingQty,
      netVarianceQty,
      netVarianceValue,
      pctComplete,
      inScopeVerified,
      missingList
    };

    cachedExpectedBatchesBySession[session.id] = {
      sig: cacheSig,
      expectedBatches,
      expectedQty,
      batchQtyMap,
      stageRecsMap,
      masterMap,
      metrics
    };

    return metrics;
  }

  // ── Incremental Metrics Update (Sub-millisecond O(1) execution) ──
  function applyScanToSessionMetrics(session, recordObj, prevRecord) {
    if (!session) return;
    let sessionCache = cachedExpectedBatchesBySession[session.id];
    if (!sessionCache || !sessionCache.metrics) {
      getSessionMetrics(session, true);
      return;
    }

    const m = sessionCache.metrics;
    const masterMap = sessionCache.masterMap || {};

    const newCounted = Number(recordObj.countedQty || 0);
    const prevCounted = prevRecord ? Number(prevRecord.countedQty || 0) : 0;
    const deltaCounted = newCounted - prevCounted;

    const newVariance = Number(recordObj.varianceQty || 0);
    const prevVariance = prevRecord ? Number(prevRecord.varianceQty || 0) : 0;
    const deltaVariance = newVariance - prevVariance;

    const part = masterMap[recordObj.jmrefNo] || {};
    const unitPrice = Number(part.salePrice || part.standardCost || 0);
    const deltaValue = deltaVariance * unitPrice;

    m.verifiedQty += deltaCounted;
    m.netVarianceQty += deltaVariance;
    m.netVarianceValue += deltaValue;

    if (!prevRecord) {
      m.verifiedBatches += 1;
      const cleanNo = (recordObj.batchNo || '').trim().toLowerCase();
      const mIdx = (m.missingList || []).findIndex(b => b.id === recordObj.batchId || (b.batchNo && b.batchNo.trim().toLowerCase() === cleanNo));
      if (mIdx !== -1) {
        const removedItem = m.missingList[mIdx];
        const expQty = Number(recordObj.expectedQty != null ? recordObj.expectedQty : (removedItem && removedItem.expectedQty) || 0);
        m.missingList.splice(mIdx, 1);
        m.missingBatches = Math.max(0, m.missingBatches - 1);
        m.missingQty = Math.max(0, m.missingQty - expQty);
      }
    } else {
      if (prevRecord.verificationStatus === 'verified_match') m.exactMatches = Math.max(0, m.exactMatches - 1);
      else if (prevRecord.verificationStatus === 'verified_variance') m.varianceBatches = Math.max(0, m.varianceBatches - 1);
      else if (prevRecord.verificationStatus === 'stage_mismatch') m.stageMismatches = Math.max(0, m.stageMismatches - 1);
    }

    if (recordObj.verificationStatus === 'verified_match') m.exactMatches += 1;
    else if (recordObj.verificationStatus === 'verified_variance') m.varianceBatches += 1;
    else if (recordObj.verificationStatus === 'stage_mismatch') m.stageMismatches += 1;

    const totalTarget = m.expectedBatches || 1;
    const inScopeVerified = Math.max(0, m.expectedBatches - m.missingBatches);
    m.inScopeVerified = inScopeVerified;
    m.pctComplete = Math.min(100, Math.round((inScopeVerified / totalTarget) * 100));
    if (sessionCache.sig) {
      const allBatches = DB.Batches.all();
      const records = DB.AuditRecords.bySession(session.id);
      const allStageRecs = DB.StageRecords.all();
      sessionCache.sig = `${allBatches.length}|${records.length}|${allStageRecs.length}|${session.updatedAt || ''}|${session.startedAt || ''}|${session.stageScope || 'all'}`;
    }
  }

  // ── Main Render ────────────────────────────────────────────
  function render() {
    const el = document.getElementById('content');
    if (!el) return;

    const session = getActiveSession();
    if (session && typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchBySession === 'function') {
      DB.AuditRecords.fetchBySession(session.id);
    }
    if (session && session.stageScope && session.stageScope !== 'all') {
      pinnedAuditingStage = session.stageScope;
    }
    const allSessions = DB.AuditSessions.all().sort((a, b) => {
      if (a.status === 'in_progress' && b.status !== 'in_progress') return -1;
      if (a.status !== 'in_progress' && b.status === 'in_progress') return 1;
      const dateA = a.startedAt || a.createdAt || a.date || a.id || '';
      const dateB = b.startedAt || b.createdAt || b.date || b.id || '';
      return dateB.localeCompare(dateA);
    });
    const metrics = getSessionMetrics(session);
    const currentUser = getCurrentUser();

    const inProgressSessions = allSessions.filter(s => s.status === 'in_progress');
    const completedSessions = allSessions.filter(s => s.status !== 'in_progress');

    const formatSessionOption = (s) => {
      const isSelected = session && session.id === s.id ? 'selected' : '';
      const statusIcon = s.status === 'in_progress' ? '🟢' : '🔒';
      const scopeLabel = s.stageScope === 'all' ? 'All Stages' : (STAGE_LABELS[s.stageScope] || s.stageScope || 'All');
      const rawDate = s.startedAt || s.createdAt || s.date || '';
      const dateStr = rawDate ? (rawDate.length > 10 ? rawDate.slice(0, 10) : rawDate) : 'No Date';
      const auditor = s.auditorName || s.createdBy || 'Auditor';
      const isMine = isUserSession(s);
      const myTag = isMine ? ' [My Session]' : '';
      const title = s.title || ('Audit #' + s.id);
      return `<option value="${s.id}" ${isSelected}>${statusIcon} ${title} [${scopeLabel}] • ${dateStr} (${auditor})${myTag}</option>`;
    };

    let sessionOptionsHtml = '';
    if (allSessions.length === 0) {
      sessionOptionsHtml = '<option value="">No Audit Sessions Found</option>';
      if (typeof DB !== 'undefined' && DB.AuditSessions && typeof DB.AuditSessions.fetchRemote === 'function' && !render._hasTriggeredRemoteFetch) {
        render._hasTriggeredRemoteFetch = true;
        DB.AuditSessions.fetchRemote().then(() => {
          render();
        }).catch(() => {});
      }
    } else if (inProgressSessions.length > 0 && completedSessions.length > 0) {
      sessionOptionsHtml = `
        <optgroup label="🟢 Active In-Progress Sessions (${inProgressSessions.length})">
          ${inProgressSessions.map(formatSessionOption).join('')}
        </optgroup>
        <optgroup label="🔒 Completed / Finalized Sessions (${completedSessions.length})">
          ${completedSessions.map(formatSessionOption).join('')}
        </optgroup>
      `;
    } else if (inProgressSessions.length > 0) {
      sessionOptionsHtml = `
        <optgroup label="🟢 Active In-Progress Sessions (${inProgressSessions.length})">
          ${inProgressSessions.map(formatSessionOption).join('')}
        </optgroup>
      `;
    } else {
      sessionOptionsHtml = `
        <optgroup label="🔒 Completed / Finalized Sessions (${completedSessions.length})">
          ${completedSessions.map(formatSessionOption).join('')}
        </optgroup>
      `;
    }

    el.innerHTML = `
      <div class="animate-in" style="display:flex; flex-direction:column; gap:20px;">
        
        <!-- Header & Session Selector Toolbar -->
        <div class="card" style="padding:16px 20px;">
          <div class="flex items-center justify-between" style="flex-wrap:wrap; gap:16px;">
            <div>
              <div class="flex items-center gap-2">
                <h2 class="font-bold" style="font-size:20px; color:var(--text-main); margin:0;">📋 Monthly Physical Stock Taking &amp; Audit</h2>
                ${session ? `<span class="badge ${session.status === 'in_progress' ? 'badge-green' : 'badge-gray'}">${session.status === 'in_progress' ? '🟢 Active Session' : '🔒 Closed / Finalized'}</span>` : ''}
                ${currentUser ? `<span class="badge badge-blue text-xs" title="Logged in as ${currentUser.name || currentUser.username}">👤 ${currentUser.name || currentUser.username}</span>` : ''}
              </div>
              <p class="text-sm text-muted mt-1" style="margin:0;">Barcode-driven physical stock count, stage verification, discrepancy logging &amp; reconciliation reports.</p>
            </div>

            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              <div class="form-group mb-0" style="min-width:280px; max-width:460px;">
                <select id="audit-session-select" class="form-control" onchange="StockAuditModule.switchSession(this.value)" style="font-weight:600;">
                  ${sessionOptionsHtml}
                </select>
              </div>
              
              <button class="btn btn-primary btn-sm" onclick="StockAuditModule.openNewSessionModal()">
                ➕ New Audit Session
              </button>
              
              ${session && session.status === 'in_progress' ? `
                <button class="btn btn-danger btn-sm" onclick="StockAuditModule.finalizeSession('${session.id}')">
                  🏁 Close &amp; Finalize Audit
                </button>
              ` : ''}

              ${session && (metrics.stageMismatches > 0 || (DB.AuditRecords && DB.AuditRecords.bySession(session.id).some(r => r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage)))) ? `
                <button class="btn btn-warning btn-sm font-bold" onclick="StockAuditModule.openStageRealignmentModal('${session.id}')" title="Synchronize physical floor stages with Plant Head sign-off">
                  ⚡ Sync Physical Floor Stages
                </button>
              ` : ''}

              ${session ? `
                <button class="btn btn-teal btn-sm" onclick="StockAuditModule.exportAuditExcel('${session.id}')">
                  📊 Export Report (Excel)
                </button>
              ` : ''}
            </div>
          </div>

          <!-- Session Progress Bar & Details -->
          ${session ? `
            <div style="margin-top:16px; padding-top:14px; border-top:1px solid var(--border);">
              <div class="flex items-center justify-between text-xs text-muted mb-1">
                <span><strong>Scope:</strong> ${session.stageScope === 'all' ? '🏢 Full Factory & Store' : '🏭 ' + (STAGE_LABELS[session.stageScope] || session.stageScope)} | <strong>Auditor:</strong> ${session.auditorName || '—'} | <strong>Started:</strong> ${formatDate(session.startedAt)}</span>
                <span class="font-bold text-blue" id="audit-progress-text">${formatAuditProgressText(session, metrics)}</span>
              </div>
              <div style="width:100%; height:8px; background:var(--border); border-radius:4px; overflow:hidden;">
                <div id="audit-progress-bar" style="width:${metrics.pctComplete}%; height:100%; background:linear-gradient(90deg, var(--accent-blue), #10b981); border-radius:4px; transition:width 0.3s;"></div>
              </div>
            </div>
            ${session.status === 'completed' ? `
              <div style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; flex-wrap: wrap;">
                <div style="display: flex; align-items: center; gap: 8px;">
                  <span style="font-size: 16px;">🔒</span>
                  <div>
                    <span style="font-weight: 700; font-size: 13px; color: #065f46;">FINALIZED &amp; LOCKED AUDIT SESSION</span>
                    <span style="font-size: 12px; color: var(--text-muted); margin-left: 6px;">Closed on ${formatDate(session.completedAt || session.snapshotAt)}</span>
                  </div>
                </div>
                <div style="font-size: 12px; color: #047857; font-weight: 600;">
                  ✓ Status &amp; counts permanently frozen. New batches produced after closing are excluded.
                </div>
              </div>
            ` : ''}
          ` : ''}
        </div>

        ${!session ? `
          <div class="empty-state card" style="padding:48px 24px; text-align:center;">
            <div class="empty-icon" style="font-size:48px; margin-bottom:12px;">📋</div>
            <h3 class="font-bold" style="font-size:18px; color:var(--text-main);">No Stock Audit Session Active</h3>
            <p class="text-muted text-sm" style="max-width:480px; margin:8px auto 20px;">Start a new monthly stock taking session to scan batch barcodes, record physical counted quantities, and detect stage or count discrepancies.</p>
            <button class="btn btn-primary" onclick="StockAuditModule.openNewSessionModal()">🚀 Start Monthly Stock Taking Session</button>
          </div>
        ` : `
          <!-- KPI Summary Cards -->
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:14px;">
            <div class="card" style="padding:14px 18px; border-left:4px solid var(--accent-blue);">
              <div class="text-xs text-muted font-bold">TOTAL EXPECTED (BOOK)</div>
              <div class="font-bold text-blue mt-1" style="font-size:22px;"><span id="audit-kpi-expected-batches">${formatNum(metrics.expectedBatches)}</span> <span class="text-xs text-muted font-normal">batches</span></div>
              <div class="text-xs text-muted mt-1"><span id="audit-kpi-expected-qty">${formatNum(metrics.expectedQty)}</span> total pcs</div>
            </div>

            <div class="card" style="padding:14px 18px; border-left:4px solid #10b981;">
              <div class="text-xs text-muted font-bold">VERIFIED ON FLOOR</div>
              <div class="font-bold text-success mt-1" style="font-size:22px;"><span id="audit-kpi-verified-batches">${formatNum(metrics.verifiedBatches)}</span> <span class="text-xs text-muted font-normal">batches</span></div>
              <div class="text-xs text-muted mt-1" id="audit-kpi-verified-qty-sub">${formatNum(metrics.verifiedQty)} pcs counted (${metrics.pctComplete}%)</div>
            </div>

            <div class="card" style="padding:14px 18px; border-left:4px solid #f59e0b;">
              <div class="text-xs text-muted font-bold">COUNT VARIANCES</div>
              <div class="font-bold text-amber mt-1" style="font-size:22px;"><span id="audit-kpi-variance-batches">${formatNum(metrics.varianceBatches)}</span> <span class="text-xs text-muted font-normal">batches</span></div>
              <div class="text-xs ${metrics.netVarianceQty < 0 ? 'text-danger' : 'text-success'} mt-1 font-semibold" id="audit-kpi-variance-sub">
                ${metrics.netVarianceQty >= 0 ? '+' : ''}${formatNum(metrics.netVarianceQty)} pcs (${metrics.netVarianceValue >= 0 ? '+' : ''}₹${formatNum(Math.round(metrics.netVarianceValue))})
              </div>
            </div>

            <div class="card" style="padding:14px 18px; border-left:4px solid #8b5cf6;">
              <div class="text-xs text-muted font-bold">STAGE MISMATCHES</div>
              <div class="font-bold text-purple mt-1" style="font-size:22px;"><span id="audit-kpi-mismatch-batches">${formatNum(metrics.stageMismatches)}</span> <span class="text-xs text-muted font-normal">batches</span></div>
              <div class="text-xs text-muted mt-1">Found in different stage</div>
              ${metrics.stageMismatches > 0 ? `
                <button class="btn btn-warning btn-xs font-bold mt-2" style="width:100%;" onclick="StockAuditModule.openStageRealignmentModal('${session.id}')">
                  ⚡ Sync Stages (${metrics.stageMismatches})
                </button>
              ` : ''}
            </div>

            <div class="card" style="padding:14px 18px; border-left:4px solid #ef4444;">
              <div class="text-xs text-muted font-bold">MISSING / UNSCANNED</div>
              <div class="font-bold text-danger mt-1" style="font-size:22px;"><span id="audit-kpi-missing-batches">${formatNum(metrics.missingBatches)}</span> <span class="text-xs text-muted font-normal">batches</span></div>
              <div class="text-xs text-danger mt-1 font-semibold" id="audit-kpi-missing-qty-sub">${formatNum(metrics.missingQty)} pcs unverified</div>
            </div>
          </div>

          <!-- Main Tab Navigation -->
          <div class="card" style="padding:0; overflow:hidden;">
            <div style="display:flex; border-bottom:1px solid var(--border); background:rgba(0,0,0,0.02); overflow-x:auto;">
              <button class="btn btn-ghost" style="border-radius:0; padding:12px 20px; font-weight:600; border-bottom:3px solid ${activeTab === 'scanner' ? 'var(--accent-blue)' : 'transparent'}; color:${activeTab === 'scanner' ? 'var(--accent-blue)' : 'var(--text-muted)'};" onclick="StockAuditModule.switchTab('scanner')">
                📷 Barcode Scan &amp; Count
              </button>
              <button class="btn btn-ghost" style="border-radius:0; padding:12px 20px; font-weight:600; border-bottom:3px solid ${activeTab === 'verified' ? 'var(--accent-blue)' : 'transparent'}; color:${activeTab === 'verified' ? 'var(--accent-blue)' : 'var(--text-muted)'};" onclick="StockAuditModule.switchTab('verified')">
                ✅ Verified Batches (<span id="audit-tab-badge-verified">${metrics.verifiedBatches}</span>)
              </button>
              <button class="btn btn-ghost" style="border-radius:0; padding:12px 20px; font-weight:600; border-bottom:3px solid ${activeTab === 'missing' ? 'var(--accent-blue)' : 'transparent'}; color:${activeTab === 'missing' ? 'var(--accent-blue)' : 'var(--text-muted)'};" onclick="StockAuditModule.switchTab('missing')">
                ❌ Missing / Unscanned (<span id="audit-tab-badge-missing">${metrics.missingBatches}</span>)
              </button>
              <button class="btn btn-ghost" style="border-radius:0; padding:12px 20px; font-weight:600; border-bottom:3px solid ${activeTab === 'sessions' ? 'var(--accent-blue)' : 'transparent'}; color:${activeTab === 'sessions' ? 'var(--accent-blue)' : 'var(--text-muted)'};" onclick="StockAuditModule.switchTab('sessions')">
                📁 Session History (${allSessions.length})
              </button>
            </div>

            <div style="padding:20px;">
              ${renderTabContent(session, metrics)}
            </div>
          </div>
        `}
      </div>

      <!-- New Session Modal -->
      ${renderNewSessionModal()}
      
      <!-- Verification Modal -->
      ${renderVerificationModal()}

      <!-- Cross-Session Audit Lineage Modal -->
      ${renderBatchAuditLineageModal()}

      <!-- Post-Audit Stage Realignment Modal -->
      ${renderStageRealignmentModal()}
    `;

    // Focus barcode input if on scanner tab
    if (activeTab === 'scanner') {
      setTimeout(() => {
        const inp = document.getElementById('audit-barcode-input');
        if (inp) inp.focus();
      }, 100);
    }
  }

  // ── Render Active Tab Content ──────────────────────────────
  function renderTabContent(session, metrics) {
    if (activeTab === 'scanner') {
      return renderScannerTab(session);
    } else if (activeTab === 'verified') {
      return renderVerifiedTab(session);
    } else if (activeTab === 'missing') {
      return renderMissingTab(session, metrics);
    } else if (activeTab === 'sessions') {
      return renderSessionsTab();
    }
    return '';
  }

  // ── Tab 1: Scanner Interface ───────────────────────────────
  function renderScannerTab(session) {
    const records = DB.AuditRecords.bySession(session.id).sort((a, b) => (b.scannedAt || '').localeCompare(a.scannedAt || ''));
    const recentScans = records.slice(0, 8);

    return `
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:24px; align-items:start;">
        
        <!-- Left: Rapid Scan Input Box -->
        <div style="background:var(--bg-input); padding:20px; border-radius:12px; border:2px dashed var(--border);">
          <div class="flex items-center justify-between mb-3">
            <label class="form-label font-bold" style="font-size:14px; color:var(--text-main); margin:0;">
              🔍 Scan Batch Barcode / QR Code
            </label>
            <span class="badge badge-blue">Ready for Scanner</span>
          </div>

          <div class="flex gap-2 mb-3">
            <input type="text" id="audit-barcode-input" class="form-control" placeholder="Scan or type Batch No (e.g. 7031-1708262-11)..." autocomplete="off" onkeydown="if(event.key==='Enter') StockAuditModule.handleScanSubmit(this.value)">
            <button class="btn btn-primary" onclick="StockAuditModule.handleScanSubmit(document.getElementById('audit-barcode-input').value)">
              Verify
            </button>
            <button class="btn btn-secondary" onclick="StockAuditModule.openCameraScanner()" title="Open Mobile Camera Scanner">
              📷 Camera
            </button>
          </div>

          <div style="display:flex; gap:12px; align-items:center; justify-content:space-between; margin-top:12px; padding:10px 12px; background:var(--card-bg); border-radius:8px; border:1px solid var(--border); flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:8px;">
              <input type="checkbox" id="audit-rapid-scan-toggle" ${rapidScanMode ? 'checked' : ''} onchange="StockAuditModule.toggleRapidScan(this.checked)" style="width:16px; height:16px; cursor:pointer;">
              <label for="audit-rapid-scan-toggle" class="font-bold text-xs" style="color:var(--text-main); cursor:pointer;">
                ⚡ Rapid Scan (Auto-Verify Exact Matches)
              </label>
            </div>

            <div style="display:flex; align-items:center; gap:6px;">
              <span class="text-xs font-semibold text-muted">📌 Sticky Rack:</span>
              <input type="text" id="audit-pinned-rack-input" class="form-control form-control-sm" placeholder="e.g. Rack A-02" value="${pinnedRackLocation}" style="width:120px; font-weight:600;" oninput="StockAuditModule.updatePinnedRack(this.value)">
            </div>
          </div>

          <div style="display:flex; gap:12px; flex-wrap:wrap; margin-top:12px; font-size:12px; color:var(--text-muted);">
            <div>💡 <strong>Auditing Stage:</strong> 
              ${session && session.stageScope && session.stageScope !== 'all' ? `
                <select id="audit-floor-stage-lock" class="form-control form-control-sm" disabled style="display:inline-block; width:auto; margin-left:4px; font-weight:700; background:var(--bg-glass-hover); opacity:0.9;">
                  <option value="${session.stageScope}" selected>${STAGE_LABELS[session.stageScope] || session.stageScope}</option>
                </select>
                <span class="badge badge-teal text-xs ml-1" style="vertical-align:middle;">🔒 Locked by Session Scope</span>
              ` : `
                <select id="audit-floor-stage-lock" class="form-control form-control-sm" style="display:inline-block; width:auto; margin-left:4px;" onchange="StockAuditModule.updateAuditingStage(this.value)">
                  <option value="auto" ${pinnedAuditingStage === 'auto' ? 'selected' : ''}>⚡ Auto-detect registered stage</option>
                  <option value="store" ${pinnedAuditingStage === 'store' ? 'selected' : ''}>Store</option>
                  <option value="production" ${pinnedAuditingStage === 'production' ? 'selected' : ''}>Production / Moulding</option>
                  <option value="cryogenic" ${pinnedAuditingStage === 'cryogenic' ? 'selected' : ''}>Cryogenic</option>
                  <option value="deflashing" ${pinnedAuditingStage === 'deflashing' ? 'selected' : ''}>Flash Removal</option>
                  <option value="waiting-trimming" ${pinnedAuditingStage === 'waiting-trimming' ? 'selected' : ''}>Waiting for Trimming</option>
                  <option value="trimming" ${pinnedAuditingStage === 'trimming' ? 'selected' : ''}>Trimming</option>
                  <option value="post-curing" ${pinnedAuditingStage === 'post-curing' ? 'selected' : ''}>Post Curing</option>
                  <option value="waiting-visual" ${pinnedAuditingStage === 'waiting-visual' ? 'selected' : ''}>Waiting for Visual</option>
                  <option value="visual" ${pinnedAuditingStage === 'visual' ? 'selected' : ''}>Visual Inspection</option>
                  <option value="gauge" ${pinnedAuditingStage === 'gauge' ? 'selected' : ''}>Gauge Inspection</option>
                  <option value="quality" ${pinnedAuditingStage === 'quality' ? 'selected' : ''}>Quality Final</option>
                </select>
              `}
            </div>
          </div>

          <!-- Last Scanned Batch Card Preview -->
          <div id="audit-last-scan-container" style="margin-top:20px;">
            ${renderLastScannedCard()}
          </div>
        </div>

        <!-- Right: Recent Scans Stream -->
        <div>
          <div class="flex items-center justify-between mb-3">
            <h4 class="font-bold" style="font-size:14px; color:var(--text-main); margin:0;">
              🕒 Recent Scans Stream (This Session)
            </h4>
            <span class="text-xs text-muted" id="audit-recent-scans-count">${records.length} Total Verified</span>
          </div>

          <div id="audit-recent-scans-container">
            ${recentScans.length === 0 ? `
              <div class="empty-state" id="audit-recent-scans-empty" style="padding:28px; background:var(--card-bg); border:1px solid var(--border); border-radius:8px;">
                <p class="text-sm text-muted">No batches scanned yet in this session. Scan a barcode above to begin verification.</p>
              </div>
            ` : `
              <div id="audit-recent-scans-list" style="display:flex; flex-direction:column; gap:8px;">
                ${recentScans.map(r => renderRecentScanItemHtml(r)).join('')}
              </div>
            `}
          </div>
        </div>

      </div>
    `;
  }

  function renderRecentScanItemHtml(r) {
    let badgeCls = 'badge-green';
    let statusText = 'Exact Match';
    if (r.verificationStatus === 'verified_variance') {
      badgeCls = 'badge-amber';
      statusText = `${r.varianceQty >= 0 ? '+' : ''}${r.varianceQty} Variance`;
    } else if (r.verificationStatus === 'stage_mismatch') {
      badgeCls = 'badge-purple';
      statusText = 'Stage Mismatch';
    }

    const ageConfig = getAuditProdAgeConfig();
    let ageDays = r.productionAgeDays;
    let isAging = r.ageAlert;
    if (ageDays == null && r.batchId) {
      const b = DB.Batches.find(r.batchId);
      if (b) {
        const info = getBatchProductionAge(b, ageConfig.thresholdDays);
        ageDays = info.ageDays;
        isAging = info.isOverThreshold;
      }
    }

    const ageLabel = (ageConfig.enabled && ageDays != null) ? (
      isAging ? `<span class="badge badge-amber font-bold" style="font-size:10px; margin-left:6px;" title="Aging alert: ${ageDays} days old">⏳ ${ageDays}d old</span>`
              : `<span class="badge badge-gray" style="font-size:10px; margin-left:6px;" title="${ageDays} days old">📅 ${ageDays}d old</span>`
    ) : '';

    return `
      <div class="audit-scan-row animate-in" style="display:flex; justify-content:space-between; align-items:center; padding:10px 14px; background:var(--card-bg); border:1px solid var(--border); border-radius:8px; font-size:13px;">
        <div>
          <div class="font-semibold text-blue flex items-center">
            ${r.batchNo}
            ${ageLabel}
          </div>
          <div class="text-xs text-muted">JMREF ${r.jmrefNo || '—'} | ${STAGE_LABELS[r.scannedStage] || r.scannedStage || '—'} ${r.rackLocation ? `(${r.rackLocation})` : ''}</div>
        </div>
        <div style="text-align:right;">
          <div><strong>${formatNum(r.countedQty)}</strong> pcs <span class="badge ${badgeCls}" style="font-size:10px;">${statusText}</span></div>
          <div class="text-xs text-muted">${formatDate(r.scannedAt)} by ${r.scannedBy || 'Auditor'}</div>
        </div>
      </div>
    `;
  }

  function updateScannerDomFast(session, matchedBatch, recordObj) {
    // 1. Update Last Scanned Preview Card immediately
    const lastScanBox = document.getElementById('audit-last-scan-container');
    if (lastScanBox) {
      lastScanBox.innerHTML = renderLastScannedCard();
    }

    // 2. Prepend scan item to Recent Scans Stream immediately
    const emptyState = document.getElementById('audit-recent-scans-empty');
    if (emptyState) emptyState.remove();

    const streamContainer = document.getElementById('audit-recent-scans-container');
    let streamList = document.getElementById('audit-recent-scans-list');
    if (!streamList && streamContainer) {
      streamContainer.innerHTML = `<div id="audit-recent-scans-list" style="display:flex; flex-direction:column; gap:8px;"></div>`;
      streamList = document.getElementById('audit-recent-scans-list');
    }

    if (streamList) {
      const itemHtml = renderRecentScanItemHtml(recordObj);
      streamList.insertAdjacentHTML('afterbegin', itemHtml);

      // Keep stream at a reasonable max limit (e.g. 8 items)
      while (streamList.children.length > 8) {
        streamList.removeChild(streamList.lastElementChild);
      }
    }

    // 3. Fast KPI & Badge update
    const records = DB.AuditRecords.bySession(session.id);
    const countBadge = document.getElementById('audit-recent-scans-count');
    if (countBadge) countBadge.textContent = `${records.length} Total Verified`;

    const tabBadgeVerified = document.getElementById('audit-tab-badge-verified');
    if (tabBadgeVerified) tabBadgeVerified.textContent = records.length;

    // Recalculate metrics using session cache (takes <1ms)
    const metrics = getSessionMetrics(session);

    const kpiVerifiedBatches = document.getElementById('audit-kpi-verified-batches');
    if (kpiVerifiedBatches) kpiVerifiedBatches.textContent = formatNum(metrics.verifiedBatches);

    const kpiVerifiedQtySub = document.getElementById('audit-kpi-verified-qty-sub');
    if (kpiVerifiedQtySub) kpiVerifiedQtySub.textContent = `${formatNum(metrics.verifiedQty)} pcs counted (${metrics.pctComplete}%)`;

    const kpiVarianceBatches = document.getElementById('audit-kpi-variance-batches');
    if (kpiVarianceBatches) kpiVarianceBatches.textContent = formatNum(metrics.varianceBatches);

    const kpiVarianceSub = document.getElementById('audit-kpi-variance-sub');
    if (kpiVarianceSub) {
      kpiVarianceSub.className = `text-xs ${metrics.netVarianceQty < 0 ? 'text-danger' : 'text-success'} mt-1 font-semibold`;
      kpiVarianceSub.textContent = `${metrics.netVarianceQty >= 0 ? '+' : ''}${formatNum(metrics.netVarianceQty)} pcs (${metrics.netVarianceValue >= 0 ? '+' : ''}₹${formatNum(Math.round(metrics.netVarianceValue))})`;
    }

    const kpiMismatchBatches = document.getElementById('audit-kpi-mismatch-batches');
    if (kpiMismatchBatches) kpiMismatchBatches.textContent = formatNum(metrics.stageMismatches);

    const kpiMissingBatches = document.getElementById('audit-kpi-missing-batches');
    if (kpiMissingBatches) kpiMissingBatches.textContent = formatNum(metrics.missingBatches);

    const kpiMissingQtySub = document.getElementById('audit-kpi-missing-qty-sub');
    if (kpiMissingQtySub) kpiMissingQtySub.textContent = `${formatNum(metrics.missingQty)} pcs unverified`;

    const tabBadgeMissing = document.getElementById('audit-tab-badge-missing');
    if (tabBadgeMissing) tabBadgeMissing.textContent = metrics.missingBatches;

    const progressText = document.getElementById('audit-progress-text');
    if (progressText) progressText.textContent = formatAuditProgressText(session, metrics);

    const progressBar = document.getElementById('audit-progress-bar');
    if (progressBar) progressBar.style.width = `${metrics.pctComplete}%`;

    // 4. Always ensure barcode input is cleared and focused ready for next continuous scan
    const inp = document.getElementById('audit-barcode-input');
    if (inp) {
      inp.value = '';
      inp.focus();
    }
  }

  function renderLastScannedCard() {
    if (!lastScannedBatch) {
      return `
        <div style="padding:16px; background:var(--card-bg); border-radius:8px; border:1px solid var(--border); text-align:center; color:var(--text-muted); font-size:12.5px;">
          Ready to scan. Point your barcode reader at the batch label or type the batch number.
        </div>
      `;
    }

    const b = lastScannedBatch.batch;
    const rec = lastScannedBatch.record;
    const ageConfig = getAuditProdAgeConfig();
    const ageInfo = lastScannedBatch.ageInfo || getBatchProductionAge(b, ageConfig.thresholdDays);

    let statusBadge = '<span class="badge badge-green">Exact Match</span>';
    if (rec.verificationStatus === 'verified_variance') {
      statusBadge = `<span class="badge badge-amber font-bold">${rec.varianceQty >= 0 ? '+' : ''}${rec.varianceQty} pcs Variance</span>`;
    } else if (rec.verificationStatus === 'stage_mismatch') {
      statusBadge = '<span class="badge badge-purple font-bold">Stage Mismatch</span>';
    }

    const ageBadge = (ageConfig.enabled && ageInfo.prodDateStr) ? `
      <span class="badge ${ageInfo.isOverThreshold ? 'badge-amber font-bold' : 'badge-gray'}" style="font-size:11px;" title="Production Date: ${ageInfo.formattedDate}">
        ${ageInfo.isOverThreshold ? '⏳ ' : '📅 '}${ageInfo.ageDays} days old
      </span>
    ` : '';

    return `
      <div style="padding:14px 16px; background:rgba(37,99,235,0.06); border-radius:8px; border:1px solid var(--accent-blue);">
        <div class="flex items-center justify-between mb-2">
          <span class="text-xs font-bold text-blue">✅ LAST VERIFIED BATCH</span>
          <div class="flex items-center gap-1.5">
            ${ageBadge}
            ${statusBadge}
          </div>
        </div>
        <div class="font-bold" style="font-size:15px; color:var(--primary);">${b.batchNo}</div>
        <div class="text-xs text-muted mt-1">
          Part No: <strong>${b.partNo || '—'}</strong> | JMREF: <strong>${b.jmrefNo || '—'}</strong>
          ${ageInfo.prodDateStr ? ` | Prod Date: <strong>${ageInfo.formattedDate}</strong> (${ageInfo.ageDays}d old)` : ''}
        </div>
        ${(ageConfig.enabled && ageInfo.isOverThreshold) ? `
          <div style="margin-top:8px; padding:6px 10px; background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.3); border-radius:6px; font-size:11.5px; color:#b45309; font-weight:600; display:flex; align-items:center; gap:6px;">
            <span>⏳</span>
            <span>Batch is <strong>${ageInfo.ageDays} days old</strong> from production date (${ageInfo.formattedDate}) &mdash; Alert Threshold: ${ageInfo.thresholdDays} days</span>
          </div>
        ` : ''}
        <div class="flex items-center justify-between mt-2 pt-2" style="border-top:1px dashed var(--border); font-size:12.5px;">
          <span>Expected: <strong>${formatNum(rec.expectedQty)}</strong> pcs (${STAGE_LABELS[rec.expectedStage] || rec.expectedStage})</span>
          <span>Counted: <strong class="text-success">${formatNum(rec.countedQty)}</strong> pcs (${STAGE_LABELS[rec.scannedStage] || rec.scannedStage})</span>
        </div>
      </div>
    `;
  }

  // ── Tab 2: Verified Batches Table ──────────────────────────
  function renderVerifiedTab(session) {
    let records = DB.AuditRecords.bySession(session.id);
    const ageConfig = getAuditProdAgeConfig();

    if (verifiedSearch) {
      const q = verifiedSearch.toLowerCase();
      records = records.filter(r => 
        (r.batchNo || '').toLowerCase().includes(q) ||
        (r.jmrefNo || '').toLowerCase().includes(q) ||
        (r.partNo || '').toLowerCase().includes(q) ||
        (r.rackLocation || '').toLowerCase().includes(q)
      );
    }

    if (verifiedStatusFilter === 'aging') {
      records = records.filter(r => {
        if (r.ageAlert) return true;
        if (r.productionAgeDays != null && r.productionAgeDays >= ageConfig.thresholdDays) return true;
        const b = DB.Batches.find(r.batchId);
        if (b) {
          const info = getBatchProductionAge(b, ageConfig.thresholdDays);
          return info.isOverThreshold;
        }
        return false;
      });
    } else if (verifiedStatusFilter) {
      records = records.filter(r => r.verificationStatus === verifiedStatusFilter);
    }

    records.sort((a, b) => (b.scannedAt || '').localeCompare(a.scannedAt || ''));

    const totalCounted = records.reduce((s, r) => s + (Number(r.countedQty) || 0), 0);
    const totalExpected = records.reduce((s, r) => s + (Number(r.expectedQty) || 0), 0);
    const totalVariance = records.reduce((s, r) => s + (Number(r.varianceQty) || 0), 0);

    const totalItems = records.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (verifiedCurrentPage > totalPages) verifiedCurrentPage = totalPages;
    if (verifiedCurrentPage < 1) verifiedCurrentPage = 1;

    const startIdx = (verifiedCurrentPage - 1) * itemsPerPage;
    const endIdx = startIdx + itemsPerPage;
    const pageItems = records.slice(startIdx, endIdx);

    let paginationHtml = '';
    if (totalPages > 1) {
      paginationHtml = `
        <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover);">
          <div class="text-sm text-muted">
            Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
          </div>
          <div class="flex gap-2">
            <button class="btn btn-secondary btn-xs" onclick="StockAuditModule.changePageVerified(${verifiedCurrentPage - 1})" ${verifiedCurrentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
            <span class="text-sm font-semibold flex items-center px-2">Page ${verifiedCurrentPage} of ${totalPages}</span>
            <button class="btn btn-secondary btn-xs" onclick="StockAuditModule.changePageVerified(${verifiedCurrentPage + 1})" ${verifiedCurrentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
          </div>
        </div>
      `;
    }

    return `
      <div>
        <div class="flex items-center justify-between gap-3 mb-4" style="flex-wrap:wrap;">
          <div class="flex items-center gap-2" style="flex-wrap:wrap; flex:1;">
            <input type="text" id="audit-verified-search" class="form-control form-control-sm" style="max-width:280px;" placeholder="Search Batch / JMREF / Part / Rack..." value="${verifiedSearch}" oninput="StockAuditModule.filterVerifiedSearch(this.value)">
            
            <select class="form-control form-control-sm" style="max-width:230px;" onchange="StockAuditModule.filterVerifiedStatus(this.value)">
              <option value="">All Verification Statuses</option>
              <option value="verified_match" ${verifiedStatusFilter === 'verified_match' ? 'selected' : ''}>Exact Match (0 Variance)</option>
              <option value="verified_variance" ${verifiedStatusFilter === 'verified_variance' ? 'selected' : ''}>Quantity Variance</option>
              <option value="stage_mismatch" ${verifiedStatusFilter === 'stage_mismatch' ? 'selected' : ''}>Stage Mismatch</option>
              <option value="aging" ${verifiedStatusFilter === 'aging' ? 'selected' : ''}>⏳ Aging Batches (&ge; ${ageConfig.thresholdDays} days)</option>
            </select>
          </div>

          <div class="text-xs text-muted">
            Showing <strong>${startIdx + 1}</strong> - <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> verified batch entries
          </div>
        </div>

        ${records.some(r => (r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage)) && !r.stageRealigned) ? `
          <div style="background: rgba(245, 158, 11, 0.08); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 8px; padding: 10px 16px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
            <div class="flex items-center gap-2">
              <span style="font-size: 18px;">⚠️</span>
              <div>
                <strong style="color: #b45309;">Stage Mismatches Detected:</strong>
                <span class="text-xs text-muted ml-1">Batches were physically scanned in a different stage than recorded in the database.</span>
              </div>
            </div>
            <button class="btn btn-warning btn-xs font-bold" onclick="StockAuditModule.openStageRealignmentModal('${session.id}')">
              ⚡ Sync Physical Floor Stages (Plant Head Sign-Off)
            </button>
          </div>
        ` : ''}

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Batch No</th>
                <th>JMREF</th>
                <th>Part No</th>
                <th>Prod Date &amp; Age</th>
                <th>System Stage</th>
                <th>Physical Stage</th>
                <th>Expected Qty</th>
                <th>Counted Qty</th>
                <th>Variance (Pcs)</th>
                <th>Location / Rack</th>
                <th>Status</th>
                <th>Auditor</th>
                <th>Timestamp</th>
                <th class="no-print">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${pageItems.length === 0 ? `
                <tr><td colspan="15" style="text-align:center; padding:24px; color:var(--text-muted);">No verified records found matching the filter.</td></tr>
              ` : pageItems.map((r, i) => {
                let badgeCls = 'badge-green';
                let statusLabel = 'Exact Match';
                if (r.verificationStatus === 'verified_variance') {
                  badgeCls = 'badge-amber';
                  statusLabel = 'Qty Variance';
                } else if (r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage)) {
                  if (r.stageRealigned) {
                    badgeCls = 'badge-green';
                    statusLabel = '✓ Realigned';
                  } else {
                    badgeCls = 'badge-purple';
                    statusLabel = 'Stage Mismatch';
                  }
                }

                const diff = Number(r.varianceQty || 0);

                let b = DB.Batches.find(r.batchId);
                let pDateStr = r.productionDate || (b ? (b.productionDate || b.createdAt || '') : '');
                let pAge = r.productionAgeDays;
                let isAging = r.ageAlert;
                if (pAge == null && b) {
                  const info = getBatchProductionAge(b, ageConfig.thresholdDays);
                  pDateStr = info.prodDateStr;
                  pAge = info.ageDays;
                  isAging = info.isOverThreshold;
                }

                let formattedProdDate = pDateStr ? formatDate(pDateStr) : '—';
                let ageBadgeHtml = (pAge != null && pDateStr) ? `
                  <div style="margin-top:2px;">
                    <span class="badge ${isAging ? 'badge-amber font-bold' : 'badge-gray'}" style="font-size:10.5px;">
                      ${isAging ? '⏳ ' : '📅 '}${pAge} days old
                    </span>
                  </div>
                ` : '';

                return `
                  <tr>
                    <td>${startIdx + i + 1}</td>
                    <td class="font-semibold text-blue">${r.batchNo}</td>
                    <td><span class="badge badge-teal">${r.jmrefNo || '—'}</span></td>
                    <td>${r.partNo || '—'}</td>
                    <td>
                      <div class="text-xs font-semibold">${formattedProdDate}</div>
                      ${ageBadgeHtml}
                    </td>
                    <td>${STAGE_LABELS[r.expectedStage] || r.expectedStage || '—'}</td>
                    <td class="${r.expectedStage !== r.scannedStage ? 'font-bold text-purple' : ''}">${STAGE_LABELS[r.scannedStage] || r.scannedStage || '—'}</td>
                    <td>${formatNum(r.expectedQty)}</td>
                    <td class="font-bold text-success">${formatNum(r.countedQty)}</td>
                    <td class="${diff < 0 ? 'text-danger font-bold' : (diff > 0 ? 'text-warning font-bold' : 'text-muted')}">
                      ${diff > 0 ? '+' : ''}${formatNum(diff)}
                    </td>
                    <td>${r.rackLocation ? `<span class="badge badge-gray">${r.rackLocation}</span>` : '—'}</td>
                    <td><span class="badge ${badgeCls}">${statusLabel}</span></td>
                    <td class="text-xs text-muted">${r.scannedBy || '—'}</td>
                    <td class="text-xs text-muted">${formatDate(r.scannedAt)}</td>
                    <td class="no-print">
                      <div class="flex items-center gap-1">
                        ${(r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage)) ? `
                          ${r.stageRealigned ? `
                            <span class="badge badge-green font-bold text-xs" title="Realigned on ${formatDate(r.realignedAt)} by ${r.realignedBy || 'Plant Head'}">✓ Realigned</span>
                          ` : `
                            <button class="btn btn-warning btn-xs font-bold" onclick="StockAuditModule.openStageRealignmentModal('${session.id}', '${r.id}')" title="Sync this batch to physical stage with Plant Head sign-off">⚡ Sync</button>
                          `}
                        ` : ''}
                        <button class="btn btn-ghost btn-xs text-danger" onclick="StockAuditModule.deleteRecord('${r.id}')" title="Delete Verification">🗑️</button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
            ${records.length > 0 ? `
              <tfoot>
                <tr class="font-bold" style="background:rgba(0,0,0,0.03);">
                  <td colspan="7" style="text-align:right;">TOTALS:</td>
                  <td>${formatNum(totalExpected)}</td>
                  <td class="text-success">${formatNum(totalCounted)}</td>
                  <td class="${totalVariance < 0 ? 'text-danger' : (totalVariance > 0 ? 'text-warning' : 'text-muted')}">${totalVariance > 0 ? '+' : ''}${formatNum(totalVariance)}</td>
                  <td colspan="5"></td>
                </tr>
              </tfoot>
            ` : ''}
          </table>
        </div>
        ${paginationHtml}
      </div>
    `;
  }

  // ── Tab 3: Missing / Unscanned Batches & Cross-Session Audit ──────
  function filterMissingCrossStatus(status) {
    missingCrossFilter = status;
    missingCurrentPage = 1;
    render();
  }

  function openBatchAuditLineageModal(batchId) {
    selectedLineageBatchId = batchId;
    render();
  }

  function closeBatchAuditLineageModal() {
    selectedLineageBatchId = null;
    render();
  }

  function renderMissingTab(session, metrics) {
    // Background fetch all audit records if not already populated
    if (!isFetchingCrossAuditRecords && typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchAll === 'function') {
      isFetchingCrossAuditRecords = true;
      DB.AuditRecords.fetchAll().then(() => {
        if (activeTab === 'missing') render();
      }).catch(err => console.warn("Cross-session audit fetch error:", err));
    }

    const allAuditRecords = DB.AuditRecords.all();
    const allSessions = DB.AuditSessions.all();
    const sessionMap = {};
    allSessions.forEach(s => { sessionMap[s.id] = s; });

    // Pre-index other sessions' records for O(1) matching
    const otherRecordsByBatchId = new Map();
    const otherRecordsByBatchNo = new Map();

    for (let i = 0; i < allAuditRecords.length; i++) {
      const r = allAuditRecords[i];
      if (r.sessionId === session.id) continue;
      if (r.batchId) {
        let list = otherRecordsByBatchId.get(r.batchId);
        if (!list) { list = []; otherRecordsByBatchId.set(r.batchId, list); }
        list.push(r);
      }
      if (r.batchNo) {
        const clean = String(r.batchNo).trim().toLowerCase();
        let list = otherRecordsByBatchNo.get(clean);
        if (!list) { list = []; otherRecordsByBatchNo.set(clean, list); }
        list.push(r);
      }
    }

    const masterMap = {};
    DB.Master.all().forEach(m => { masterMap[m.jmrefNo] = m; });

    const rawMissingList = metrics.missingList || [];
    const enrichedMissing = rawMissingList.map(b => {
      const bId = b.id;
      const cleanNo = String(b.batchNo || '').trim().toLowerCase();
      const matchesById = otherRecordsByBatchId.get(bId) || [];
      const matchesByNo = otherRecordsByBatchNo.get(cleanNo) || [];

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
      const hasStageMismatch = Boolean(latestRec && latestRec.scannedStage && b.currentStage && latestRec.scannedStage !== b.currentStage);

      const expQty = (b.expectedQty != null ? Number(b.expectedQty) : getBatchExpectedQty(b));
      const part = masterMap[b.jmrefNo] || {};
      const unitPrice = Number(part.salePrice || part.standardCost || 0);
      const deficitValue = expQty * unitPrice;

      return {
        batch: b,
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

    // ── Stage-Wise Breakdown Aggregation ──────────────────────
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
        validatedOther: 0,
        actualMissing: 0,
        actualMissingQty: 0,
        actualMissingVal: 0
      };
    });

    enrichedMissing.forEach(item => {
      const stKey = item.batch.currentStage || 'store';
      if (!stageBreakdown[stKey]) {
        stageBreakdown[stKey] = {
          key: stKey,
          label: STAGE_LABELS[stKey] || stKey,
          icon: '📦',
          missingInSession: 0,
          missingQtyInSession: 0,
          validatedOther: 0,
          actualMissing: 0,
          actualMissingQty: 0,
          actualMissingVal: 0
        };
      }
      const sb = stageBreakdown[stKey];
      sb.missingInSession++;
      sb.missingQtyInSession += item.expQty;
      if (item.isValidatedElsewhere) {
        sb.validatedOther++;
      } else {
        sb.actualMissing++;
        sb.actualMissingQty += item.expQty;
        sb.actualMissingVal += item.deficitValue;
      }
    });

    const totalMissingInSession = enrichedMissing.length;
    const totalValidatedOther = enrichedMissing.filter(x => x.isValidatedElsewhere).length;
    const totalActualMissing = enrichedMissing.filter(x => x.isActualMissing).length;
    const totalActualMissingPieces = enrichedMissing.filter(x => x.isActualMissing).reduce((s, x) => s + x.expQty, 0);
    const totalActualMissingValue = enrichedMissing.filter(x => x.isActualMissing).reduce((s, x) => s + x.deficitValue, 0);
    const totalStageShift = enrichedMissing.filter(x => x.hasStageMismatch).length;

    // ── Apply Interactive Filters ─────────────────────────────
    let filteredItems = enrichedMissing;

    if (missingSearch) {
      const q = missingSearch.toLowerCase();
      filteredItems = filteredItems.filter(item => 
        (item.batch.batchNo || '').toLowerCase().includes(q) ||
        (item.batch.jmrefNo || '').toLowerCase().includes(q) ||
        (item.batch.partNo || '').toLowerCase().includes(q) ||
        (item.latestSess?.title || '').toLowerCase().includes(q) ||
        (item.latestRec?.scannedBy || '').toLowerCase().includes(q)
      );
    }

    if (missingStageFilter) {
      filteredItems = filteredItems.filter(item => item.batch.currentStage === missingStageFilter);
    }

    if (missingCrossFilter === 'actual_missing') {
      filteredItems = filteredItems.filter(item => item.isActualMissing);
    } else if (missingCrossFilter === 'validated_other') {
      filteredItems = filteredItems.filter(item => item.isValidatedElsewhere);
    } else if (missingCrossFilter === 'stage_mismatch') {
      filteredItems = filteredItems.filter(item => item.hasStageMismatch);
    }

    const totalItems = filteredItems.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (missingCurrentPage > totalPages) missingCurrentPage = totalPages;
    if (missingCurrentPage < 1) missingCurrentPage = 1;

    const startIdx = (missingCurrentPage - 1) * itemsPerPage;
    const endIdx = startIdx + itemsPerPage;
    const pageItems = filteredItems.slice(startIdx, endIdx);

    let paginationHtml = '';
    if (totalPages > 1) {
      paginationHtml = `
        <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover);">
          <div class="text-sm text-muted">
            Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
          </div>
          <div class="flex gap-2">
            <button class="btn btn-secondary btn-xs" onclick="StockAuditModule.changePageMissing(${missingCurrentPage - 1})" ${missingCurrentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
            <span class="text-sm font-semibold flex items-center px-2">Page ${missingCurrentPage} of ${totalPages}</span>
            <button class="btn btn-secondary btn-xs" onclick="StockAuditModule.changePageMissing(${missingCurrentPage + 1})" ${missingCurrentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
          </div>
        </div>
      `;
    }

    // Generate Stage Summary Rows HTML
    const stageSummaryRowsHtml = STAGES_CONFIG.map(st => {
      const data = stageBreakdown[st.key] || { missingInSession: 0, validatedOther: 0, actualMissing: 0, actualMissingQty: 0, actualMissingVal: 0 };
      if (data.missingInSession === 0) return '';
      const recoveryRate = Math.round((data.validatedOther / data.missingInSession) * 100);
      const isSelected = missingStageFilter === st.key;

      return `
        <tr style="cursor:pointer; ${isSelected ? 'background:rgba(59,130,246,0.08); font-weight:700;' : ''}" onclick="StockAuditModule.filterMissingStage('${isSelected ? '' : st.key}')" title="Click to filter by ${st.label}">
          <td>
            <div class="flex items-center gap-2">
              <span>${st.icon}</span>
              <span class="${isSelected ? 'text-blue' : ''}">${st.label}</span>
              ${isSelected ? '<span class="badge badge-blue text-xs">Selected</span>' : ''}
            </div>
          </td>
          <td class="font-semibold">${formatNum(data.missingInSession)}</td>
          <td class="text-success font-semibold">${formatNum(data.validatedOther)}</td>
          <td class="${data.actualMissing > 0 ? 'text-danger font-bold' : 'text-muted'}">${formatNum(data.actualMissing)}</td>
          <td class="${data.actualMissingQty > 0 ? 'text-danger font-bold' : 'text-muted'}">${formatNum(data.actualMissingQty)}</td>
          <td class="${data.actualMissingVal > 0 ? 'text-danger font-semibold' : 'text-muted'}">₹${formatNum(Math.round(data.actualMissingVal))}</td>
          <td>
            <div class="flex items-center gap-2">
              <span class="badge ${recoveryRate === 100 ? 'badge-green' : (recoveryRate >= 50 ? 'badge-amber' : 'badge-red')}" style="font-size:11px;">
                ${recoveryRate}% Resolved
              </span>
            </div>
          </td>
        </tr>
      `;
    }).filter(Boolean).join('');

    return `
      <div>
        <!-- Cross-Session Reconciliation KPI Cards -->
        <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
          <div class="card" style="padding:12px 14px; border-left:4px solid #64748b;">
            <div class="text-xs text-muted font-bold uppercase">Missing in this Session</div>
            <div class="font-bold mt-1" style="font-size:20px; color:var(--text-main);">${formatNum(totalMissingInSession)} <span class="text-xs text-muted font-normal">batches</span></div>
            <div class="text-xs text-muted mt-1">Unscanned in "${escapeHtml(session.title || 'Session')}"</div>
          </div>

          <div class="card" style="padding:12px 14px; border-left:4px solid #10b981;">
            <div class="text-xs text-muted font-bold uppercase">Validated Elsewhere</div>
            <div class="font-bold text-success mt-1" style="font-size:20px;">${formatNum(totalValidatedOther)} <span class="text-xs text-muted font-normal">batches</span></div>
            <div class="text-xs text-success mt-1 font-medium">Scanned in another audit session</div>
          </div>

          <div class="card" style="padding:12px 14px; border-left:4px solid #ef4444; background:rgba(239,68,68,0.03);">
            <div class="text-xs text-danger font-bold uppercase">🚨 Actual Missing Everywhere</div>
            <div class="font-bold text-danger mt-1" style="font-size:20px;">${formatNum(totalActualMissing)} <span class="text-xs text-danger font-normal">batches</span></div>
            <div class="text-xs text-danger mt-1 font-semibold">Unscanned in ALL audit sessions</div>
          </div>

          <div class="card" style="padding:12px 14px; border-left:4px solid #f97316;">
            <div class="text-xs text-muted font-bold uppercase">Actual Deficit Pieces</div>
            <div class="font-bold text-danger mt-1" style="font-size:20px;">${formatNum(totalActualMissingPieces)} <span class="text-xs text-muted font-normal">pcs</span></div>
            <div class="text-xs text-muted mt-1">Physical quantity deficit</div>
          </div>

          <div class="card" style="padding:12px 14px; border-left:4px solid #dc2626;">
            <div class="text-xs text-muted font-bold uppercase">Est. Deficit Value</div>
            <div class="font-bold text-danger mt-1" style="font-size:20px;">₹${formatNum(Math.round(totalActualMissingValue))}</div>
            <div class="text-xs text-muted mt-1">Financial deficit valuation</div>
          </div>
        </div>

        <!-- Stage-Wise Breakdown Summary Table -->
        <div class="card mb-4" style="padding:14px 18px; border:1px solid var(--border); border-radius:10px;">
          <div class="flex items-center justify-between mb-3" style="flex-wrap:wrap; gap:8px;">
            <div>
              <h4 class="font-bold text-sm" style="margin:0; color:var(--text-main);">
                🏭 Stage-Wise Missing Batches &amp; Cross-Session Verification Summary
              </h4>
              <p class="text-xs text-muted mt-0.5" style="margin:0;">
                Click any stage row below to instantly filter the batch detail list.
              </p>
            </div>
            ${missingStageFilter ? `
              <button class="btn btn-ghost btn-xs text-blue" onclick="StockAuditModule.filterMissingStage('')">
                ✕ Clear Stage Filter (${STAGE_LABELS[missingStageFilter] || missingStageFilter})
              </button>
            ` : ''}
          </div>

          <div class="table-wrap">
            <table class="data-table" style="font-size:12px;">
              <thead>
                <tr>
                  <th>Stage Name</th>
                  <th>Missing in Session</th>
                  <th>Validated Elsewhere</th>
                  <th>🚨 Actual Missing Everywhere</th>
                  <th>Deficit Pieces</th>
                  <th>Financial Deficit (INR)</th>
                  <th>Cross-Session Resolution</th>
                </tr>
              </thead>
              <tbody>
                ${stageSummaryRowsHtml || '<tr><td colspan="7" style="text-align:center; padding:12px; color:var(--text-success);">🎉 All registered stages fully accounted for!</td></tr>'}
              </tbody>
              ${stageSummaryRowsHtml ? `
                <tfoot>
                  <tr class="font-bold" style="background:rgba(0,0,0,0.03);">
                    <td>TOTAL (ALL STAGES)</td>
                    <td>${formatNum(totalMissingInSession)}</td>
                    <td class="text-success">${formatNum(totalValidatedOther)}</td>
                    <td class="text-danger font-bold">${formatNum(totalActualMissing)}</td>
                    <td class="text-danger font-bold">${formatNum(totalActualMissingPieces)}</td>
                    <td class="text-danger font-bold">₹${formatNum(Math.round(totalActualMissingValue))}</td>
                    <td>
                      <span class="badge ${totalActualMissing === 0 ? 'badge-green' : 'badge-amber'}">
                        ${totalMissingInSession > 0 ? Math.round((totalValidatedOther / totalMissingInSession) * 100) : 100}% Overall
                      </span>
                    </td>
                  </tr>
                </tfoot>
              ` : ''}
            </table>
          </div>
        </div>

        <!-- Filter Controls Toolbar -->
        <div class="flex items-center justify-between gap-3 mb-4" style="flex-wrap:wrap;">
          <div class="flex items-center gap-2" style="flex-wrap:wrap; flex:1;">
            <input type="text" id="audit-missing-search" class="form-control form-control-sm" style="max-width:280px;" placeholder="Search Batch / JMREF / Part / Auditor..." value="${missingSearch}" oninput="StockAuditModule.filterMissingSearch(this.value)">
            
            <select class="form-control form-control-sm" style="max-width:200px;" onchange="StockAuditModule.filterMissingStage(this.value)">
              <option value="">All Registered Stages</option>
              <option value="store" ${missingStageFilter === 'store' ? 'selected' : ''}>Store</option>
              <option value="waiting-visual" ${missingStageFilter === 'waiting-visual' ? 'selected' : ''}>Waiting for Visual</option>
              <option value="visual" ${missingStageFilter === 'visual' ? 'selected' : ''}>Visual Inspection</option>
              <option value="gauge" ${missingStageFilter === 'gauge' ? 'selected' : ''}>Gauge Inspection</option>
              <option value="quality" ${missingStageFilter === 'quality' ? 'selected' : ''}>Quality Final</option>
              <option value="production" ${missingStageFilter === 'production' ? 'selected' : ''}>Production / Moulding</option>
              <option value="cryogenic" ${missingStageFilter === 'cryogenic' ? 'selected' : ''}>Cryogenic</option>
              <option value="deflashing" ${missingStageFilter === 'deflashing' ? 'selected' : ''}>Flash Removal</option>
              <option value="waiting-trimming" ${missingStageFilter === 'waiting-trimming' ? 'selected' : ''}>Waiting for Trimming</option>
              <option value="trimming" ${missingStageFilter === 'trimming' ? 'selected' : ''}>Trimming</option>
              <option value="post-curing" ${missingStageFilter === 'post-curing' ? 'selected' : ''}>Post Curing</option>
            </select>

            <!-- Cross-Session Status Filter Pills -->
            <div class="flex gap-1" style="background:var(--bg-input); padding:2px; border-radius:6px; border:1px solid var(--border);">
              <button class="btn ${missingCrossFilter === 'all' ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.filterMissingCrossStatus('all')">
                All (${totalMissingInSession})
              </button>
              <button class="btn ${missingCrossFilter === 'actual_missing' ? 'btn-danger' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.filterMissingCrossStatus('actual_missing')">
                🚨 Actual Missing (${totalActualMissing})
              </button>
              <button class="btn ${missingCrossFilter === 'validated_other' ? 'btn-success' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.filterMissingCrossStatus('validated_other')">
                ✅ Validated Elsewhere (${totalValidatedOther})
              </button>
              <button class="btn ${missingCrossFilter === 'stage_mismatch' ? 'btn-warning' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.filterMissingCrossStatus('stage_mismatch')">
                ⚠️ Stage Shift (${totalStageShift})
              </button>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <button class="btn btn-warning btn-sm" onclick="StockAuditModule.syncMissingBatchesStatus()" title="Evaluate post-audit transactions and sync batch status (Missing vs Active)">
              ⚡ Sync Missing Batches Status
            </button>
            <button class="btn btn-teal btn-sm" onclick="StockAuditModule.exportCrossSessionMissingExcel('${session.id}')" title="Export missing and cross-session validation for this session">
              📊 Export Session Report (Excel)
            </button>
            <button class="btn btn-secondary btn-sm" onclick="StockAuditModule.exportCrossSessionMissingExcel('all')" title="Export master cross-reconciliation across all monthly sessions">
              🌐 Export All Sessions Master (Excel)
            </button>
          </div>
        </div>

        <!-- Missing Batches List Table -->
        <div class="table-wrap">
          <table class="data-table" style="font-size:12px;">
            <thead>
              <tr>
                <th>#</th>
                <th>Batch No &amp; IB</th>
                <th>JMREF / Part No</th>
                <th>Registered Stage</th>
                <th>Batch Status</th>
                <th>Book Expected Qty</th>
                <th>Cross-Session Audit Status</th>
                <th>Validated Details (Floor Findings)</th>
                <th>Est. Deficit Value</th>
                <th class="no-print">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${pageItems.length === 0 ? `
                <tr><td colspan="10" style="text-align:center; padding:28px; color:var(--text-success); font-weight:600;">
                  🎉 No missing batches matching the selected filters.
                </td></tr>
              ` : pageItems.map((item, i) => {
                const b = item.batch;
                const liveBatch = (typeof DB !== 'undefined' && DB.Batches) ? (DB.Batches.find(b.id) || (b.batchNo ? DB.Batches.find(b.batchNo) : null) || b) : b;
                const batchStatus = liveBatch.status || b.status;
                const liveStage = liveBatch.currentStage || b.currentStage;
                const isMissingStatus = (batchStatus === 'missing');
                const isCompletedStatus = (batchStatus === 'completed' || liveStage === 'store');
                const isRejectedStatus = (batchStatus === 'rejected');

                return `
                  <tr>
                    <td>${startIdx + i + 1}</td>
                    <td>
                      <button class="btn btn-ghost btn-xs text-blue" onclick="App.showBatchGenealogy('${b.id}')" style="font-weight:700; padding:2px 4px;" title="View Batch Genealogy">
                        ${b.batchNo}
                      </button>
                      <div class="text-xs text-muted" style="margin-left:4px;">IB: ${b.internalBatchNo != null ? b.internalBatchNo : '—'}</div>
                    </td>
                    <td>
                      <div><span class="badge badge-teal">${b.jmrefNo || '—'}</span></div>
                      <div class="text-xs text-muted mt-0.5">${b.partNo || '—'}</div>
                    </td>
                    <td>
                      <span class="stage-chip ${liveStage}">${(STAGE_LABELS[liveStage] || liveStage || '—').toUpperCase()}</span>
                    </td>
                    <td>
                      ${isMissingStatus ? `
                        <span class="badge badge-red font-bold" style="font-size:11px; padding:3px 8px;">⚠️ Missing</span>
                        <div class="text-xs text-danger mt-0.5 font-semibold">Audit Discrepancy</div>
                      ` : isCompletedStatus ? `
                        <span class="badge badge-blue font-bold" style="font-size:11px; padding:3px 8px;">🏪 Completed (Store)</span>
                      ` : isRejectedStatus ? `
                        <span class="badge badge-gray font-bold" style="font-size:11px; padding:3px 8px;">🚫 Rejected</span>
                      ` : `
                        <span class="badge badge-green font-bold" style="font-size:11px; padding:3px 8px;">✓ Active</span>
                        ${liveBatch.missingResolvedAt ? `<div class="text-xs text-success mt-0.5 font-semibold">Post-Audit Active</div>` : ''}
                      `}
                    </td>
                    <td class="font-bold text-danger">${formatNum(item.expQty)} pcs</td>
                    <td>
                      ${item.isActualMissing ? `
                        <span class="badge badge-red font-bold" style="font-size:11px; padding:3px 8px;">🚨 ACTUAL MISSING</span>
                        <div class="text-xs text-danger font-semibold mt-1">Unscanned in all audit sessions</div>
                      ` : `
                        <span class="badge ${item.hasStageMismatch ? 'badge-amber' : 'badge-green'} font-bold" style="font-size:11px; padding:3px 8px;">
                          ${item.hasStageMismatch ? '⚠️ Validated (Stage Shift)' : '✅ Validated Elsewhere'}
                        </span>
                        <div class="text-xs font-medium text-blue mt-1">Session: ${escapeHtml(item.latestSess?.title || 'Other Session')}</div>
                      `}
                    </td>
                    <td>
                      ${item.isValidatedElsewhere ? `
                        <div>
                          <b>Stage:</b> <span class="stage-chip ${item.latestRec.scannedStage}" style="font-size:10px; padding:1px 5px;">${(STAGE_LABELS[item.latestRec.scannedStage]||item.latestRec.scannedStage||'').toUpperCase()}</span>
                          ${item.hasStageMismatch ? `<span class="badge badge-amber text-xs ml-1" title="Differs from registered location">Floor Shift</span>` : ''}
                        </div>
                        <div class="text-xs text-muted mt-0.5">
                          Counted: <b class="text-success">${formatNum(item.latestRec.countedQty)}</b> pcs 
                          ${item.latestRec.varianceQty ? `<span class="${item.latestRec.varianceQty < 0 ? 'text-danger' : 'text-warning'}">(${item.latestRec.varianceQty > 0 ? '+' : ''}${formatNum(item.latestRec.varianceQty)})</span>` : ''}
                        </div>
                        <div class="text-xs text-muted">By: ${escapeHtml(item.latestRec.scannedBy || 'Auditor')} (${formatDate(item.latestRec.scannedAt)})</div>
                      ` : `
                        <div class="text-xs text-muted font-italic">— Unverified floor deficit —</div>
                      `}
                    </td>
                    <td class="font-semibold text-danger">
                      <div>₹${formatNum(Math.round(item.deficitValue))}</div>
                      <div class="text-xs text-muted font-normal">@ ₹${item.unitPrice.toFixed(2)}/pc</div>
                    </td>
                    <td class="no-print">
                      <div class="flex gap-1">
                        <button class="btn btn-primary btn-xs" onclick="StockAuditModule.openVerificationModalForBatch('${b.id}')" title="Verify Count in this Session">
                          🔍 Verify
                        </button>
                        <button class="btn btn-secondary btn-xs" onclick="StockAuditModule.openBatchAuditLineageModal('${b.id}')" title="View Cross-Session History">
                          📜 History
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
            ${filteredItems.length > 0 ? `
              <tfoot>
                <tr class="font-bold text-danger" style="background:rgba(239,68,68,0.05);">
                  <td colspan="5" style="text-align:right;">FILTERED DEFICIT TOTALS:</td>
                  <td>${formatNum(filteredItems.reduce((s, x) => s + x.expQty, 0))} pcs</td>
                  <td colspan="2"></td>
                  <td>₹${formatNum(Math.round(filteredItems.reduce((s, x) => s + x.deficitValue, 0)))}</td>
                  <td></td>
                </tr>
              </tfoot>
            ` : ''}
          </table>
        </div>
        ${paginationHtml}
      </div>
    `;
  }

  // ── Tab 4: Audit Sessions & History ────────────────────────
  function setSessionHistoryFilter(f) {
    sessionHistoryFilter = f;
    render();
  }

  function renderSessionsTab() {
    if (!isFetchingCrossAuditRecords && typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchAll === 'function') {
      isFetchingCrossAuditRecords = true;
      DB.AuditRecords.fetchAll().then(() => {
        if (activeTab === 'sessions') render();
      }).catch(err => console.warn("Session history audit fetch error:", err));
    }

    const allSessions = DB.AuditSessions.all().sort((a, b) => {
      if (a.status === 'in_progress' && b.status !== 'in_progress') return -1;
      if (a.status !== 'in_progress' && b.status === 'in_progress') return 1;
      const dateA = a.startedAt || a.createdAt || a.date || a.id || '';
      const dateB = b.startedAt || b.createdAt || b.date || b.id || '';
      return dateB.localeCompare(dateA);
    });
    const currentUser = getCurrentUser();
    const mySessions = allSessions.filter(isUserSession);
    const inProgressSessions = allSessions.filter(s => s.status === 'in_progress');

    let displayedSessions = allSessions;
    if (sessionHistoryFilter === 'my') {
      displayedSessions = mySessions;
    } else if (sessionHistoryFilter === 'active') {
      displayedSessions = inProgressSessions;
    }

    return `
      <div>
        <div class="flex items-center justify-between mb-4" style="flex-wrap:wrap; gap:12px;">
          <div>
            <h4 class="font-bold" style="font-size:15px; color:var(--text-main); margin:0;">
              📁 Multi-User Audit Sessions &amp; History
            </h4>
            <p class="text-xs text-muted mt-1" style="margin:0;">Manage concurrent active floor audit sessions across different departments and auditors.</p>
          </div>
          
          <div class="flex items-center gap-2" style="flex-wrap:wrap;">
            <!-- Filter Pills -->
            <div class="flex gap-1" style="background:var(--bg-input); padding:3px; border-radius:6px; border:1px solid var(--border);">
              <button class="btn ${sessionHistoryFilter === 'all' ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.setSessionHistoryFilter('all')">
                All (${allSessions.length})
              </button>
              <button class="btn ${sessionHistoryFilter === 'my' ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.setSessionHistoryFilter('my')">
                👤 My Sessions (${mySessions.length})
              </button>
              <button class="btn ${sessionHistoryFilter === 'active' ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="StockAuditModule.setSessionHistoryFilter('active')">
                🟢 In Progress (${inProgressSessions.length})
              </button>
            </div>

            <button class="btn btn-teal btn-sm" onclick="StockAuditModule.exportCrossSessionMissingExcel('all')" title="Export factory-wide master cross-audit reconciliation">
              🌐 Master Cross-Audit Report (Excel)
            </button>
            <button class="btn btn-primary btn-sm" onclick="StockAuditModule.openNewSessionModal()">
              ➕ Start New Audit Session
            </button>
          </div>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Session Title</th>
                <th>Scope</th>
                <th>Status</th>
                <th>Auditor / Creator</th>
                <th>Started Date</th>
                <th>Completed Date</th>
                <th>Verified Batches</th>
                <th>Variance Pcs</th>
                <th class="no-print">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${displayedSessions.length === 0 ? `
                <tr><td colspan="10" style="text-align:center; padding:24px; color:var(--text-muted);">
                  ${sessionHistoryFilter === 'my' ? 'You have no audit sessions yet. Click "Start New Audit Session" to begin.' : 'No audit sessions found for the selected filter.'}
                </td></tr>
              ` : displayedSessions.map((s, i) => {
                const recs = DB.AuditRecords.bySession(s.id);
                const sMetrics = (s.status === 'completed' && s.metrics) ? s.metrics : getSessionMetrics(s);
                const totalVariance = sMetrics.netVarianceQty != null ? sMetrics.netVarianceQty : recs.reduce((sum, r) => sum + (Number(r.varianceQty) || 0), 0);
                const isCurrent = currentSessionId === s.id;
                const isMine = isUserSession(s);

                const verifiedCellHtml = s.status === 'completed' && sMetrics.expectedBatches
                  ? `<div class="font-semibold text-success">${sMetrics.verifiedBatches} / ${sMetrics.expectedBatches} batches</div><div class="text-xs text-muted font-normal">${sMetrics.pctComplete}% complete (${sMetrics.missingBatches} missing)</div>`
                  : `<div class="font-semibold text-success">${recs.length} / ${sMetrics.expectedBatches} batches</div><div class="text-xs text-muted font-normal">${sMetrics.pctComplete}% complete (${sMetrics.missingBatches} remaining)</div>`;

                return `
                  <tr class="${isCurrent ? 'bg-primary-light font-semibold' : ''}" style="${isCurrent ? 'border-left:4px solid var(--accent-blue);' : ''}">
                    <td>${i + 1}</td>
                    <td>
                      <div class="font-bold text-blue">${s.title || s.id}</div>
                      ${isCurrent ? '<span class="badge badge-blue text-xs mt-1">⭐ Currently Active</span>' : ''}
                    </td>
                    <td>${s.stageScope === 'all' ? 'All Factory & Store' : (STAGE_LABELS[s.stageScope] || s.stageScope)}</td>
                    <td>
                      <span class="badge ${s.status === 'in_progress' ? 'badge-green' : 'badge-gray'}">
                        ${s.status === 'in_progress' ? '🟢 Active' : '🔒 Closed (Locked)'}
                      </span>
                    </td>
                    <td>
                      <div>${s.auditorName || s.createdBy || '—'}</div>
                      ${isMine ? '<span class="badge badge-teal text-xs mt-1">👤 My Session</span>' : ''}
                    </td>
                    <td class="text-xs text-muted">${formatDate(s.startedAt)}</td>
                    <td class="text-xs text-muted">${s.completedAt ? formatDate(s.completedAt) : '—'}</td>
                    <td>${verifiedCellHtml}</td>
                    <td class="${totalVariance < 0 ? 'text-danger font-bold' : (totalVariance > 0 ? 'text-warning font-bold' : 'text-muted')}">
                      ${totalVariance > 0 ? '+' : ''}${formatNum(totalVariance)}
                    </td>
                    <td class="no-print">
                      <div class="flex gap-1">
                        ${isCurrent ? `
                          <button class="btn btn-primary btn-xs" disabled style="opacity:0.7;">Active</button>
                        ` : `
                          <button class="btn btn-secondary btn-xs" onclick="StockAuditModule.switchSession('${s.id}')">Select</button>
                        `}
                        <button class="btn btn-teal btn-xs" onclick="StockAuditModule.exportAuditExcel('${s.id}')">📊 Excel</button>
                        ${s.status === 'completed' ? `
                          <button class="btn btn-ghost btn-xs" onclick="StockAuditModule.reopenSession('${s.id}')" title="Re-open Session">🔓</button>
                        ` : ''}
                        <button class="btn btn-ghost btn-xs text-danger" onclick="StockAuditModule.deleteSession('${s.id}')" title="Delete Session">🗑️</button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ── Modals: New Session ────────────────────────────────────
  function renderNewSessionModal() {
    const currentUser = getCurrentUser();
    const defaultAuditor = currentUser ? (currentUser.name || currentUser.username) : '';
    const defaultTitle = `${defaultAuditor ? defaultAuditor + ' - ' : ''}${new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })} Monthly Stock Audit`;

    return `
      <div class="modal-overlay hidden" id="modal-audit-new-session">
        <div class="modal modal-md">
          <div class="modal-header">
            <h3>➕ Start New Monthly Stock Taking Session</h3>
            <button class="modal-close" onclick="StockAuditModule.closeModal('modal-audit-new-session')">✕</button>
          </div>
          <div class="modal-body">
            <div class="form-group">
              <label class="form-label">Audit Session Title <span class="required">*</span></label>
              <input type="text" id="new-audit-title" class="form-control" placeholder="e.g. August 2026 Monthly Stock Audit" value="${defaultTitle}">
            </div>

            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label">Audit Scope <span class="required">*</span></label>
                <select id="new-audit-scope" class="form-control" onchange="StockAuditModule.onAuditScopeChange(this.value)">
                  <option value="all">🏢 Full Factory Audit (All Stages &amp; Store)</option>
                  <option value="store">🏪 Finished Goods Store Only</option>
                  <option value="single">🎯 Specific WIP Department / Single Stage</option>
                  <option value="production">🏭 Moulding / Production Stage</option>
                  <option value="cryogenic">❄️ Cryogenic Deflashing</option>
                  <option value="deflashing">🔧 Manual DE Flashing</option>
                  <option value="waiting-trimming">⏳ Waiting for Trimming</option>
                  <option value="trimming">✂️ Trimming Stage</option>
                  <option value="post-curing">🔥 Post Curing</option>
                  <option value="waiting-visual">⏳ Waiting for Visual Inspection</option>
                  <option value="visual">👁️ Visual Inspection Department</option>
                  <option value="gauge">📏 Gauge Inspection</option>
                  <option value="quality">⭐ Quality Final QC</option>
                </select>
                <p class="text-xs text-muted mt-1" id="new-audit-scope-note">Full factory audit covers all active WIP stages plus finished goods store.</p>
              </div>

              <div class="form-group">
                <label class="form-label flex justify-between items-center">
                  <span>Audit Stage <span class="required">*</span></span>
                  <span id="new-audit-stage-lock-badge" class="badge badge-gray text-xs" style="padding:2px 8px;">🔒 Locked to Full Factory</span>
                </label>
                <select id="new-audit-stage" class="form-control" disabled style="font-weight:600; background:var(--bg-glass-hover);" onchange="StockAuditModule.onAuditStageChange(this.value)">
                  <option value="all">🏢 All Factory Stages &amp; Finished Goods Store</option>
                  <option value="store">🏪 Store / Finished Goods</option>
                  <option value="production">🏭 Moulding / Production</option>
                  <option value="cryogenic">❄️ Cryogenic Deflashing</option>
                  <option value="deflashing">🔧 Manual DE Flashing</option>
                  <option value="waiting-trimming">⏳ Waiting for Trimming</option>
                  <option value="trimming">✂️ Trimming Stage</option>
                  <option value="post-curing">🔥 Post Curing</option>
                  <option value="waiting-visual">⏳ Waiting for Visual Inspection</option>
                  <option value="visual">👁️ Visual Inspection Department</option>
                  <option value="gauge">📏 Gauge Inspection</option>
                  <option value="quality">⭐ Quality Final QC</option>
                </select>
                <p class="text-xs text-muted mt-1" id="new-audit-stage-help">Audit stage is locked to all stages for full factory audit.</p>
              </div>
            </div>

            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label">Lead Auditor Name <span class="required">*</span></label>
                <input type="text" id="new-audit-auditor" class="form-control" placeholder="Auditor Name" value="${defaultAuditor}">
              </div>
              <div class="form-group">
                <label class="form-label">Audit Start Date</label>
                <input type="date" id="new-audit-date" class="form-control" value="${new Date().toISOString().slice(0, 10)}">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Audit Objective / Notes</label>
              <textarea id="new-audit-notes" class="form-control" rows="2" placeholder="e.g. Monthly physical inventory verification for reconciliation and variance reporting"></textarea>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="StockAuditModule.closeModal('modal-audit-new-session')">Cancel</button>
            <button class="btn btn-primary" onclick="StockAuditModule.submitNewSession()">🚀 Create &amp; Start Audit</button>
          </div>
        </div>
      </div>
    `;
  }

  // ── Modals: Batch Verification Confirmation ────────────────
  function renderVerificationModal() {
    return `
      <div class="modal-overlay hidden" id="modal-audit-verify">
        <div class="modal modal-md">
          <div class="modal-header">
            <h3>🔍 Verify Physical Batch Stock</h3>
            <button class="modal-close" onclick="StockAuditModule.closeModal('modal-audit-verify')">✕</button>
          </div>
          <div class="modal-body">
            <input type="hidden" id="v-batch-id">
            <input type="hidden" id="v-batch-no">
            <input type="hidden" id="v-jmref">
            <input type="hidden" id="v-partno">
            <input type="hidden" id="v-expected-qty">
            <input type="hidden" id="v-expected-stage">

            <!-- Batch Summary Banner -->
            <div id="v-batch-banner" style="padding:14px 16px; background:var(--bg-input); border-radius:8px; margin-bottom:16px; border:1px solid var(--border);">
              <!-- Injected dynamically -->
            </div>

            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label">Physical Stage Scanned At <span class="required">*</span></label>
                <select id="v-physical-stage" class="form-control" onchange="StockAuditModule.checkStageMismatch()">
                  <option value="store">Store</option>
                  <option value="production">Production / Moulding</option>
                  <option value="cryogenic">Cryogenic</option>
                  <option value="deflashing">Flash Removal</option>
                  <option value="waiting-trimming">Waiting for Trimming</option>
                  <option value="trimming">Trimming</option>
                  <option value="post-curing">Post Curing</option>
                  <option value="waiting-visual">Waiting for Visual</option>
                  <option value="visual">Visual Inspection</option>
                  <option value="gauge">Gauge Inspection</option>
                  <option value="quality">Quality Final</option>
                </select>
                <div id="v-stage-mismatch-alert" class="text-xs text-purple font-bold mt-1 hidden">
                  ⚠️ Note: Stage differs from registered system location!
                </div>
              </div>

              <div class="form-group">
                <label class="form-label">Physical Counted Quantity <span class="required">*</span></label>
                <input type="number" id="v-counted-qty" class="form-control font-bold" min="0" oninput="StockAuditModule.calcVariancePreview()">
                <div id="v-variance-preview" class="text-xs mt-1 font-semibold">
                  <!-- Injected dynamically -->
                </div>
              </div>
            </div>

            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label">Bin / Rack Location</label>
                <input type="text" id="v-rack-location" class="form-control" placeholder="e.g. Rack A-02 / Bin 14">
              </div>
              <div class="form-group">
                <label class="form-label">Auditor Name</label>
                <input type="text" id="v-auditor-name" class="form-control" value="${(Auth.getSession() || {}).name || ''}">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Audit Notes / Discrepancy Reason (Optional)</label>
              <input type="text" id="v-audit-notes" class="form-control" placeholder="e.g. Shortage of 10 pcs due to damage, relocated to visual">
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="StockAuditModule.closeModal('modal-audit-verify')">Cancel</button>
            <button class="btn btn-primary" onclick="StockAuditModule.saveBatchVerification()">💾 Save Verification</button>
          </div>
        </div>
      </div>
    `;
  }

  // ── Modal: Cross-Session Audit Lineage ──────────────────────
  function renderBatchAuditLineageModal() {
    if (!selectedLineageBatchId) return '';
    const b = DB.Batches.find(selectedLineageBatchId) || (DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived().find(x => x.id === selectedLineageBatchId) : null);
    if (!b) return '';

    const allRecords = DB.AuditRecords.all();
    const allSessions = DB.AuditSessions.all();
    const sessionMap = {};
    allSessions.forEach(s => { sessionMap[s.id] = s; });

    const cleanNo = String(b.batchNo || '').trim().toLowerCase();
    const records = allRecords.filter(r => 
      r.batchId === b.id || (cleanNo && r.batchNo && String(r.batchNo).trim().toLowerCase() === cleanNo)
    ).sort((x, y) => (y.scannedAt || '').localeCompare(x.scannedAt || ''));

    const masterPart = DB.Master.all().find(m => m.jmrefNo === b.jmrefNo) || {};
    const unitPrice = Number(masterPart.salePrice || masterPart.standardCost || 0);

    return `
      <div class="modal-overlay" id="modal-batch-audit-lineage" style="z-index:1600;">
        <div class="modal modal-lg" style="max-width:860px; border-radius:14px;">
          <div class="modal-header">
            <div>
              <h3 style="margin:0;">📜 Cross-Session Stock Audit History</h3>
              <p class="text-xs text-muted mt-1" style="margin:0;">Batch verification trail across all monthly physical stock taking sessions.</p>
            </div>
            <button class="modal-close" onclick="StockAuditModule.closeBatchAuditLineageModal()">✕</button>
          </div>
          <div class="modal-body" style="padding:20px; max-height:75vh; overflow-y:auto;">
            <!-- Batch Header Card -->
            <div style="background:var(--bg-input); border:1px solid var(--border); border-radius:10px; padding:14px 16px; margin-bottom:16px;">
              <div class="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div>
                  <span class="text-xs text-muted font-semibold uppercase">Batch Number</span>
                  <div class="font-bold text-blue">${b.batchNo}</div>
                  <div class="text-xs text-muted">IB: ${b.internalBatchNo != null ? b.internalBatchNo : '—'}</div>
                </div>
                <div>
                  <span class="text-xs text-muted font-semibold uppercase">Part / JMREF</span>
                  <div class="font-bold">${b.partNo || '—'}</div>
                  <div><span class="badge badge-teal">${b.jmrefNo || '—'}</span></div>
                </div>
                <div>
                  <span class="text-xs text-muted font-semibold uppercase">Registered Stage</span>
                  <div class="mt-1"><span class="stage-chip ${b.currentStage}">${(STAGE_LABELS[b.currentStage]||b.currentStage||'—').toUpperCase()}</span></div>
                </div>
                <div>
                  <span class="text-xs text-muted font-semibold uppercase">Expected Qty / Value</span>
                  <div class="font-bold text-danger">${formatNum(getBatchExpectedQty(b))} pcs</div>
                  <div class="text-xs text-muted">Est. ₹${formatNum(Math.round(getBatchExpectedQty(b) * unitPrice))}</div>
                </div>
              </div>
            </div>

            <!-- Verification Status Banner -->
            ${records.length === 0 ? `
              <div style="background:rgba(239,68,68,0.08); border-left:4px solid #ef4444; border-radius:6px; padding:12px 16px; margin-bottom:16px;">
                <div class="font-bold text-danger text-sm">🚨 ACTUAL MISSING BATCH (Unscanned Everywhere)</div>
                <div class="text-xs text-danger mt-1">This batch has NEVER been scanned or verified in any monthly stock taking session. It represents a true unverified physical deficit.</div>
              </div>
            ` : `
              <div style="background:rgba(16,185,129,0.08); border-left:4px solid #10b981; border-radius:6px; padding:12px 16px; margin-bottom:16px;">
                <div class="font-bold text-success text-sm">✅ SCANNED IN ${records.length} STOCK TAKING SESSION(S)</div>
                <div class="text-xs text-muted mt-1">This batch was physically verified on the shop floor in the session(s) listed below.</div>
              </div>
            `}

            <!-- Audit Scans Table -->
            <div class="table-wrap">
              <table class="data-table" style="font-size:12px;">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Session Title</th>
                    <th>Audit Date</th>
                    <th>Physical Stage Scanned</th>
                    <th>Expected</th>
                    <th>Counted</th>
                    <th>Variance</th>
                    <th>Rack / Bin</th>
                    <th>Auditor</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  ${records.length === 0 ? `
                    <tr><td colspan="10" style="text-align:center; padding:20px; color:var(--text-muted);">No audit verification records found for this batch.</td></tr>
                  ` : records.map((r, i) => {
                    const sess = sessionMap[r.sessionId] || { title: r.sessionId };
                    const isMismatch = r.scannedStage && b.currentStage && r.scannedStage !== b.currentStage;
                    return `
                      <tr>
                        <td>${i + 1}</td>
                        <td class="font-bold text-blue">${escapeHtml(sess.title || 'Audit Session')}</td>
                        <td class="text-xs text-muted">${formatDate(r.scannedAt || sess.startedAt)}</td>
                        <td>
                          <span class="stage-chip ${r.scannedStage}">${(STAGE_LABELS[r.scannedStage]||r.scannedStage||'').toUpperCase()}</span>
                          ${isMismatch ? `<span class="badge badge-amber text-xs ml-1" title="Differs from registered location">Shift</span>` : ''}
                        </td>
                        <td>${formatNum(r.expectedQty)}</td>
                        <td class="font-bold text-success">${formatNum(r.countedQty)}</td>
                        <td class="${r.varianceQty < 0 ? 'text-danger font-bold' : (r.varianceQty > 0 ? 'text-warning font-bold' : 'text-muted')}">
                          ${r.varianceQty > 0 ? '+' : ''}${formatNum(r.varianceQty)}
                        </td>
                        <td>${escapeHtml(r.rackLocation || '—')}</td>
                        <td>${escapeHtml(r.scannedBy || '—')}</td>
                        <td class="text-muted" style="max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(r.notes||'')}">${escapeHtml(r.notes || '—')}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="StockAuditModule.closeBatchAuditLineageModal()">Close</button>
          </div>
        </div>
      </div>
    `;
  }

  // ── Modal: Post-Audit Physical Stage Realignment ───────────
  function renderStageRealignmentModal() {
    return `
      <div class="modal-overlay hidden" id="modal-audit-stage-realignment" style="z-index:1600;">
        <div class="modal modal-lg" style="max-width:920px; border-radius:14px;">
          <div class="modal-header" style="background:linear-gradient(135deg, rgba(245,158,11,0.1), rgba(217,119,6,0.1)); border-bottom:1px solid rgba(245,158,11,0.25);">
            <div class="flex items-center gap-2">
              <span style="font-size:22px;">⚡</span>
              <div>
                <h3 style="margin:0; font-size:16px; color:var(--text-main);">Post-Audit Physical Stage Realignment</h3>
                <p class="text-xs text-muted" style="margin:2px 0 0 0;" id="realign-modal-subtitle">Authorized Plant Head sign-off to update live batch locations to their physically verified stages.</p>
              </div>
            </div>
            <button class="modal-close" onclick="StockAuditModule.closeModal('modal-audit-stage-realignment')">✕</button>
          </div>
          <div class="modal-body" style="padding:20px; max-height:75vh; overflow-y:auto;" id="realign-modal-body">
            <!-- Injected dynamically by openStageRealignmentModal -->
          </div>
          <div class="modal-footer" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
            <button class="btn btn-secondary" onclick="StockAuditModule.closeModal('modal-audit-stage-realignment')">Close</button>
            <button class="btn btn-warning font-bold" id="btn-confirm-realign" onclick="StockAuditModule.submitStageRealignment()">
              ⚡ Approve &amp; Sync Stages
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function openStageRealignmentModal(sessionId, preselectedRecordId = null) {
    const session = DB.AuditSessions.find(sessionId) || getActiveSession();
    if (!session) {
      showToast('No active audit session found.', 'warning');
      return;
    }

    const records = DB.AuditRecords.bySession(session.id);
    const mismatchRecords = records.filter(r => r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage));

    if (mismatchRecords.length === 0) {
      showToast('No stage mismatches found in this audit session. All verified batches match their system stages!', 'info');
      return;
    }

    currentRealignmentSessionId = session.id;

    if (preselectedRecordId) {
      selectedRealignmentRecordIds = new Set([preselectedRecordId]);
    } else {
      const pending = mismatchRecords.filter(r => !r.stageRealigned);
      if (pending.length > 0) {
        selectedRealignmentRecordIds = new Set(pending.map(r => r.id));
      } else {
        selectedRealignmentRecordIds = new Set(mismatchRecords.map(r => r.id));
      }
    }

    const currentUser = getCurrentUser();
    let defaultApprover = currentUser ? (currentUser.name || currentUser.username) : '';
    let defaultRole = 'Plant Head / Operations Head';
    if (currentUser && currentUser.role === 'admin') {
      defaultRole = 'Administrator / Plant Head';
    } else if (currentUser && currentUser.username === 'gm') {
      defaultApprover = 'Gnana Prakasham';
      defaultRole = 'General Manager / Plant Head';
    }
    if (!defaultApprover) {
      defaultApprover = 'Gnana Prakasham (GM / Plant Head)';
    }

    const subtitleEl = document.getElementById('realign-modal-subtitle');
    if (subtitleEl) {
      subtitleEl.innerHTML = `Session: <strong>${escapeHtml(session.title || session.id)}</strong> — ${mismatchRecords.length} batch(es) physically verified in different stages.`;
    }

    const modalBody = document.getElementById('realign-modal-body');
    if (!modalBody) return;

    const rowsHtml = mismatchRecords.map((r, idx) => {
      const isChecked = selectedRealignmentRecordIds.has(r.id);
      const b = DB.Batches.find(r.batchId) || {};
      return `
        <tr style="${r.stageRealigned ? 'background:rgba(16,185,129,0.03);' : ''}">
          <td style="text-align:center;">
            <input type="checkbox" class="realign-batch-checkbox" value="${r.id}" ${isChecked ? 'checked' : ''} onchange="StockAuditModule.toggleRealignmentRow('${r.id}', this.checked)">
          </td>
          <td>
            <a href="javascript:void(0)" onclick="GenealogyModule?.openBatchModal('${escapeHtml(r.batchNo)}')" class="font-bold text-blue hover:underline">
              ${escapeHtml(r.batchNo)}
            </a>
            ${b.internalBatchNo ? `<span class="badge badge-gray ml-1" style="font-size:10px;">IB:${b.internalBatchNo}</span>` : ''}
          </td>
          <td>
            <span class="badge badge-teal">${escapeHtml(r.jmrefNo || '—')}</span>
            <span class="text-xs text-muted ml-1">${escapeHtml(r.partNo || '')}</span>
          </td>
          <td>
            <span class="stage-chip ${r.expectedStage}">${STAGE_LABELS[r.expectedStage] || r.expectedStage}</span>
            <span style="font-weight:bold; margin:0 4px; color:var(--text-muted);">&rarr;</span>
            <span class="stage-chip ${r.scannedStage}" style="border:1.5px solid #f59e0b; font-weight:700;">${STAGE_LABELS[r.scannedStage] || r.scannedStage}</span>
          </td>
          <td class="font-bold text-success">${formatNum(r.countedQty)}</td>
          <td class="text-xs text-muted">${r.rackLocation ? `<span class="badge badge-gray">${escapeHtml(r.rackLocation)}</span>` : '—'}</td>
          <td class="text-xs text-muted">${escapeHtml(r.scannedBy || 'Auditor')}<br><span style="font-size:10.5px;">${(r.scannedAt || '').slice(0, 10)}</span></td>
          <td>
            ${r.stageRealigned 
              ? `<span class="badge badge-green font-bold text-xs" title="Realigned on ${formatDate(r.realignedAt)} by ${escapeHtml(r.realignedBy || 'Plant Head')}">✓ Realigned</span>`
              : `<span class="badge badge-amber font-bold text-xs">Pending Sync</span>`}
          </td>
        </tr>
      `;
    }).join('');

    modalBody.innerHTML = `
      <div style="background:rgba(245,158,11,0.06); border:1px solid rgba(245,158,11,0.25); border-radius:8px; padding:12px 16px; margin-bottom:16px;">
        <div class="flex items-center justify-between" style="flex-wrap:wrap; gap:8px;">
          <div>
            <strong style="color:#b45309; font-size:13px;">⚡ One-Click Physical Stage Synchronization</strong>
            <span class="text-xs text-muted ml-2">(${mismatchRecords.length} batches detected with location shifts)</span>
          </div>
          <div class="text-xs font-semibold text-muted">
            Auditor: <strong>${escapeHtml(session.auditorName || '—')}</strong> | Scope: <strong>${session.stageScope}</strong>
          </div>
        </div>
        <p class="text-xs text-muted mt-2 mb-0" style="line-height:1.5;">
          Physical inspection proved these batches are currently sitting in the floor stages shown below. Authorized sign-off updates the live database stage and creates official StageRecords movement entries with Plant Head sign-off.
        </p>
      </div>

      <div class="table-wrap mb-4" style="border:1px solid var(--border); border-radius:8px; max-height:260px; overflow-y:auto;">
        <table class="data-table" style="font-size:12px; margin:0;">
          <thead style="position:sticky; top:0; background:var(--bg-card); z-index:2;">
            <tr>
              <th style="width:36px; text-align:center;">
                <input type="checkbox" id="realign-select-all" ${selectedRealignmentRecordIds.size === mismatchRecords.length ? 'checked' : ''} onchange="StockAuditModule.toggleAllRealignmentRows(this.checked)">
              </th>
              <th>Batch No</th>
              <th>JMREF / Part</th>
              <th>System Stage &rarr; Physically Found Stage</th>
              <th>Counted Pcs</th>
              <th>Rack / Bin</th>
              <th>Auditor &amp; Time</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>

      <!-- Plant Head Sign-off Authorization Form -->
      <div style="background:var(--bg-input); border:1px solid var(--border); border-radius:8px; padding:16px;">
        <h4 style="font-size:13px; margin:0 0 10px 0; display:flex; align-items:center; gap:6px;">
          <span>✍️</span> <strong style="color:var(--text-main);">Plant Head / Authorized Sign-Off</strong>
        </h4>
        <div class="form-row-2">
          <div class="form-group mb-2">
            <label class="form-label text-xs">Approver Name <span class="required">*</span></label>
            <input type="text" id="realign-approver-name" class="form-control form-control-sm" value="${escapeHtml(defaultApprover)}" placeholder="e.g. Gnana Prakasham (GM) / Plant Head">
          </div>
          <div class="form-group mb-2">
            <label class="form-label text-xs">Designation / Role <span class="required">*</span></label>
            <input type="text" id="realign-approver-role" class="form-control form-control-sm" value="${escapeHtml(defaultRole)}" placeholder="e.g. Plant Head / General Manager">
          </div>
        </div>
        <div class="form-group mb-2">
          <label class="form-label text-xs">Sign-Off Notes / Authorization Remarks</label>
          <input type="text" id="realign-notes" class="form-control form-control-sm" value="Approved physical stage realignment based on monthly stock audit floor count">
        </div>
        <div class="flex items-center gap-2 mt-3" style="padding-top:8px; border-top:1px dashed var(--border);">
          <input type="checkbox" id="realign-certify-check" checked style="cursor:pointer; width:16px; height:16px;">
          <label for="realign-certify-check" class="text-xs font-semibold cursor-pointer" style="margin:0; color:var(--text-main);">
            I certify that the physical floor stock has been inspected and approve updating live batch records to their physically verified stages.
          </label>
        </div>
      </div>
    `;

    updateRealignmentSubmitButton(selectedRealignmentRecordIds.size);
    document.getElementById('modal-audit-stage-realignment')?.classList.remove('hidden');
  }

  function toggleRealignmentRow(recordId, isChecked) {
    if (isChecked) {
      selectedRealignmentRecordIds.add(recordId);
    } else {
      selectedRealignmentRecordIds.delete(recordId);
    }
    updateRealignmentSubmitButton(selectedRealignmentRecordIds.size);
  }

  function toggleAllRealignmentRows(isChecked) {
    if (!currentRealignmentSessionId) return;
    const records = DB.AuditRecords.bySession(currentRealignmentSessionId);
    const mismatchRecords = records.filter(r => r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage));

    if (isChecked) {
      selectedRealignmentRecordIds = new Set(mismatchRecords.map(r => r.id));
    } else {
      selectedRealignmentRecordIds.clear();
    }

    const checkboxes = document.querySelectorAll('.realign-batch-checkbox');
    checkboxes.forEach(cb => { cb.checked = isChecked; });

    updateRealignmentSubmitButton(selectedRealignmentRecordIds.size);
  }

  function updateRealignmentSubmitButton(count) {
    const btn = document.getElementById('btn-confirm-realign');
    if (btn) {
      btn.innerHTML = `⚡ Approve &amp; Sync Stages (${count} Batches)`;
      btn.disabled = (count === 0);
    }
  }

  async function submitStageRealignment() {
    if (!currentRealignmentSessionId) return;
    const session = DB.AuditSessions.find(currentRealignmentSessionId);
    if (!session) return;

    if (!selectedRealignmentRecordIds || selectedRealignmentRecordIds.size === 0) {
      showToast('Please select at least one batch to realign.', 'warning');
      return;
    }

    const certifyCheck = document.getElementById('realign-certify-check');
    if (certifyCheck && !certifyCheck.checked) {
      showToast('Please check the authorization certification to proceed.', 'warning');
      return;
    }

    const approverName = (document.getElementById('realign-approver-name')?.value || '').trim();
    if (!approverName) {
      showToast('Please enter the Approver / Plant Head name.', 'warning');
      return;
    }

    const approverRole = (document.getElementById('realign-approver-role')?.value || '').trim() || 'Plant Head';
    const notes = (document.getElementById('realign-notes')?.value || '').trim() || 'Audit Floor Realignment';

    const submitBtn = document.getElementById('btn-confirm-realign');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '⏳ Syncing Stages to Cloud DB...';
    }

    try {
      const records = DB.AuditRecords.bySession(session.id);
      const selectedRecords = records.filter(r => selectedRealignmentRecordIds.has(r.id));
      const todayStr = new Date().toISOString().slice(0, 10);
      const realignOps = [];
      let updatedCount = 0;

      for (const r of selectedRecords) {
        if (!r.batchId) continue;
        const batch = DB.Batches.find(r.batchId);
        if (!batch) continue;

        const fromStage = batch.currentStage || r.expectedStage || 'store';
        const toStage = r.scannedStage;
        const transferQty = Number(r.countedQty || r.expectedQty || batch.currentQty || batch.initialQty || 0);

        realignOps.push({
          type: 'insert',
          table: 'stageRecords',
          record: {
            batchId: batch.id,
            stage: fromStage,
            inputQty: transferQty,
            outputQty: transferQty,
            lossQty: 0,
            movedTo: toStage,
            movedFrom: fromStage,
            date: todayStr,
            recordedBy: approverName,
            notes: `Post-Audit Physical Realignment to ${STAGE_LABELS[toStage] || toStage}. Approved by Plant Head (${approverName} - ${approverRole}). Session: "${session.title}". ${notes}`
          }
        });

        const batchUpdates = {
          currentStage: toStage,
          rackLocation: r.rackLocation || batch.rackLocation || ''
        };

        if (toStage === 'store') {
          batchUpdates.status = 'completed';
          batchUpdates.completedAt = new Date().toISOString();
          batchUpdates.remainingQty = transferQty;
        } else {
          batchUpdates.status = 'active';
        }

        realignOps.push({
          type: 'update',
          table: 'batches',
          id: batch.id,
          changes: batchUpdates
        });

        realignOps.push({
          type: 'update',
          table: 'auditRecords',
          id: r.id,
          changes: {
            stageRealigned: true,
            realignedAt: new Date().toISOString(),
            realignedBy: `${approverName} (${approverRole})`,
            realignmentNotes: notes
          }
        });

        updatedCount++;
      }

      if (realignOps.length > 0) {
        await DB.commitBatchAsync(realignOps);
      }

      // 4. Log in AuditLogs
      if (DB.AuditLogs && DB.AuditLogs.log) {
        DB.AuditLogs.log(
          'Stage Realignment',
          'stock-audit',
          `Realigned ${updatedCount} batch(es) to physically verified stages in session "${session.title}". Signed off by: ${approverName} (${approverRole})`,
          approverName
        );
      }

      closeModal('modal-audit-stage-realignment');
      showToast(`⚡ Realignment Complete: Successfully updated ${updatedCount} batch(es) to verified floor stages with Plant Head sign-off!`, 'success');

      delete cachedExpectedBatchesBySession[session.id];
      render();
    } catch (err) {
      console.error('Stage realignment error:', err);
      showToast('Error syncing stages: ' + (err.message || err), 'error');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = `⚡ Confirm &amp; Sync Stages (${selectedRealignmentRecordIds.size} Batches)`;
      }
    }
  }

  // ── Scan Processing Engine ─────────────────────────────────
  function handleScanSubmit(rawVal) {
    const query = String(rawVal || '').trim();
    if (!query) {
      showToast('Please enter or scan a batch barcode', 'warning');
      return;
    }

    const session = getActiveSession();
    if (!session) {
      showToast('Please start or select an active audit session first', 'warning');
      return;
    }

    // Clear input box
    const inp = document.getElementById('audit-barcode-input');
    if (inp) {
      inp.value = '';
      inp.focus();
    }

    // Fast indexed O(1) batch lookup
    let matchedBatch = DB.Batches.find(query);
    if (!matchedBatch) {
      const qLower = query.toLowerCase();
      // Search active batches first (~1,300 items)
      const activeBatches = DB.Batches.active ? DB.Batches.active() : [];
      matchedBatch = activeBatches.find(b => (b.batchNo || '').toLowerCase() === qLower || (b.batchNo || '').toLowerCase().includes(qLower));
      if (!matchedBatch) {
        matchedBatch = DB.Batches.all().find(b => (b.batchNo || '').toLowerCase().includes(qLower));
      }
    }

    if (!matchedBatch) {
      playAudioTone('error');
      showToast(`Batch barcode "${query}" not found in system!`, 'error');
      if (inp) inp.focus();
      return;
    }

    // Determine floor stage
    const floorStageLock = document.getElementById('audit-floor-stage-lock')?.value || pinnedAuditingStage;
    if (floorStageLock && floorStageLock !== 'auto') {
      pinnedAuditingStage = floorStageLock;
    }
    const defaultScannedStage = (pinnedAuditingStage && pinnedAuditingStage !== 'auto') ? pinnedAuditingStage : (matchedBatch.currentStage || 'store');

    // ── Missing Batch Floor Scan Reactivation ──
    if (matchedBatch.status === 'missing') {
      const reactivatedStatus = (defaultScannedStage === 'store' || matchedBatch.currentStage === 'store') ? 'completed' : 'active';
      const reactivatePayload = {
        status: reactivatedStatus,
        isArchived: false,
        missingResolvedAt: new Date().toISOString()
      };
      if (typeof DB.Batches.updateAsync === 'function') {
        DB.Batches.updateAsync(matchedBatch.id, reactivatePayload).catch(console.warn);
      } else {
        DB.Batches.update(matchedBatch.id, reactivatePayload);
      }
      matchedBatch = DB.Batches.find(matchedBatch.id) || matchedBatch;
      showToast(`⚡ Missing Batch ${matchedBatch.batchNo} located & reactivated to ${reactivatedStatus === 'completed' ? 'Completed (Store)' : 'Active'} on floor scan!`, 'success', 5000);
    }
    const expectedStage = matchedBatch.currentStage || 'store';
    const expectedQty = getBatchExpectedQty(matchedBatch);
    const rackLoc = (document.getElementById('audit-pinned-rack-input')?.value || pinnedRackLocation || matchedBatch.rackLocation || '').trim();

    // ── Check Production Date & Age based on Admin Config ──
    const ageConfig = getAuditProdAgeConfig();
    const ageInfo = getBatchProductionAge(matchedBatch, ageConfig.thresholdDays);

    // ⚡ RAPID SCAN MODE: Auto-Verify without popup modal
    if (rapidScanMode) {
      const isExactStage = (defaultScannedStage === expectedStage);
      const verificationStatus = isExactStage ? 'verified_match' : 'stage_mismatch';
      const existingRec = DB.AuditRecords.bySession(session.id).find(r => r.batchId === matchedBatch.id);
      const currentUser = getCurrentUser();
      const auditorName = (currentUser ? (currentUser.name || currentUser.username) : '') || session.auditorName || 'Auditor';

      let recordObj = null;
      if (existingRec) {
        recordObj = {
          ...existingRec,
          scannedStage: defaultScannedStage,
          expectedStage,
          expectedQty,
          countedQty: expectedQty,
          varianceQty: 0,
          verificationStatus,
          rackLocation: rackLoc,
          scannedBy: auditorName,
          scannedAt: new Date().toISOString(),
          productionDate: ageInfo.prodDateStr,
          productionAgeDays: ageInfo.ageDays,
          ageAlert: ageInfo.isOverThreshold
        };
        DB.AuditRecords.update(existingRec.id, recordObj);
      } else {
        recordObj = {
          sessionId: session.id,
          batchId: matchedBatch.id,
          batchNo: matchedBatch.batchNo,
          jmrefNo: matchedBatch.jmrefNo,
          partNo: matchedBatch.partNo,
          expectedStage,
          scannedStage: defaultScannedStage,
          expectedQty,
          countedQty: expectedQty,
          varianceQty: 0,
          verificationStatus,
          rackLocation: rackLoc,
          scannedBy: auditorName,
          scannedAt: new Date().toISOString(),
          productionDate: ageInfo.prodDateStr,
          productionAgeDays: ageInfo.ageDays,
          ageAlert: ageInfo.isOverThreshold
        };
        DB.AuditRecords.insert(recordObj);
      }

      // Update metrics cache incrementally in O(1) (<0.05ms)
      applyScanToSessionMetrics(session, recordObj, existingRec);

      // Notification & Audio Tone based on Admin Configuration
      if (ageConfig.enabled && ageInfo.isOverThreshold) {
        if (ageConfig.soundAlert) playAudioTone('warning');
        showToast(`⏳ Age Alert: Batch ${matchedBatch.batchNo} is ${ageInfo.ageDays} days old from production date (${ageInfo.formattedDate}) [Threshold: ${ageInfo.thresholdDays}d]`, 'warning', 6000);
        if (isExactStage) {
          setTimeout(() => {
            showToast(`⚡ Rapid Verified: ${matchedBatch.batchNo} (Exact Match — ${formatNum(expectedQty)} pcs in ${STAGE_LABELS[defaultScannedStage] || defaultScannedStage})`, 'success', 3000);
          }, 350);
        } else {
          setTimeout(() => {
            showToast(`⚡ Rapid Recorded: ${matchedBatch.batchNo} (Stage Mismatch: in ${STAGE_LABELS[defaultScannedStage] || defaultScannedStage})`, 'warning', 3000);
          }, 350);
        }
      } else {
        if (isExactStage) {
          playAudioTone('success');
          showToast(`⚡ Rapid Verified: ${matchedBatch.batchNo} (Exact Match — ${formatNum(expectedQty)} pcs in ${STAGE_LABELS[defaultScannedStage] || defaultScannedStage})`, 'success');
        } else {
          playAudioTone('warning');
          showToast(`⚡ Rapid Recorded: ${matchedBatch.batchNo} (Stage Mismatch: found in ${STAGE_LABELS[defaultScannedStage] || defaultScannedStage}, registered in ${STAGE_LABELS[expectedStage] || expectedStage})`, 'warning');
        }
        if (ageConfig.enabled && ageConfig.mode === 'always' && ageInfo.prodDateStr) {
          setTimeout(() => {
            showToast(`📅 Batch ${matchedBatch.batchNo} Prod Date: ${ageInfo.formattedDate} (${ageInfo.ageDays} days old)`, 'info', 3500);
          }, 350);
        }
      }

      lastScannedBatch = {
        batch: matchedBatch,
        record: recordObj,
        ageInfo: ageInfo
      };

      // Instant sub-millisecond targeted DOM update (no delay, no page flickering)
      updateScannerDomFast(session, matchedBatch, recordObj);
      return;
    }

    openVerificationModalForBatch(matchedBatch.id, defaultScannedStage);
  }

  function openCameraScanner() {
    if (typeof Scanner === 'undefined' || !Scanner.start) {
      showToast('Camera barcode scanner module not loaded', 'error');
      return;
    }
    Scanner.start('audit-barcode-input', (scannedCode) => {
      handleScanSubmit(scannedCode);
    });
  }

  function openVerificationModalForBatch(batchId, forcedScannedStage) {
    const batch = DB.Batches.find(batchId);
    if (!batch) return;

    const session = getActiveSession();
    if (!session) return;

    const expectedQty = getBatchExpectedQty(batch);
    const expectedStage = batch.currentStage || 'store';
    const scannedStage = forcedScannedStage || expectedStage;

    const ageConfig = getAuditProdAgeConfig();
    const ageInfo = getBatchProductionAge(batch, ageConfig.thresholdDays);

    // Check if already verified in this session
    const existingRec = DB.AuditRecords.bySession(session.id).find(r => r.batchId === batch.id);

    document.getElementById('v-batch-id').value = batch.id;
    document.getElementById('v-batch-no').value = batch.batchNo;
    document.getElementById('v-jmref').value = batch.jmrefNo || '';
    document.getElementById('v-partno').value = batch.partNo || '';
    document.getElementById('v-expected-qty').value = expectedQty;
    document.getElementById('v-expected-stage').value = expectedStage;

    const physicalStageSelect = document.getElementById('v-physical-stage');
    if (physicalStageSelect) {
      if (session && session.stageScope && session.stageScope !== 'all') {
        physicalStageSelect.value = session.stageScope;
        physicalStageSelect.disabled = true;
        const mismatchAlert = document.getElementById('v-stage-mismatch-alert');
        if (mismatchAlert) {
          mismatchAlert.classList.remove('hidden');
          mismatchAlert.innerHTML = `🔒 Stage locked to <strong>${STAGE_LABELS[session.stageScope] || session.stageScope}</strong> by Session Scope.`;
        }
      } else {
        physicalStageSelect.value = scannedStage;
        physicalStageSelect.disabled = false;
        checkStageMismatch();
      }
    }

    const countedQtyInput = document.getElementById('v-counted-qty');
    if (countedQtyInput) {
      countedQtyInput.value = existingRec ? existingRec.countedQty : expectedQty;
    }

    const rackInput = document.getElementById('v-rack-location');
    if (rackInput) {
      rackInput.value = existingRec ? (existingRec.rackLocation || '') : (pinnedRackLocation || batch.rackLocation || '');
    }

    const notesInput = document.getElementById('v-audit-notes');
    if (notesInput) {
      notesInput.value = existingRec ? (existingRec.notes || '') : '';
    }

    // Populate banner
    const banner = document.getElementById('v-batch-banner');
    if (banner) {
      banner.innerHTML = `
        <div class="flex items-center justify-between mb-1">
          <span class="font-bold text-blue" style="font-size:16px;">${batch.batchNo}</span>
          <div class="flex items-center gap-1.5">
            <span class="badge badge-teal">JMREF ${batch.jmrefNo || '—'}</span>
            ${(ageConfig.enabled && ageInfo.prodDateStr) ? `
              <span class="badge ${ageInfo.isOverThreshold ? 'badge-amber font-bold' : 'badge-gray'}" title="Produced on ${ageInfo.formattedDate}">
                ${ageInfo.isOverThreshold ? '⏳ ' : '📅 '}${ageInfo.ageDays} days old
              </span>
            ` : ''}
          </div>
        </div>
        <div class="text-xs text-muted">
          Part No: <strong>${batch.partNo || '—'}</strong> | Registered Stage: <strong>${STAGE_LABELS[expectedStage] || expectedStage}</strong>
          ${ageInfo.prodDateStr ? ` | Prod Date: <strong>${ageInfo.formattedDate}</strong> (${ageInfo.ageDays}d old)` : ''}
        </div>
        <div class="mt-2 text-xs" style="color:var(--text-main);">Book Expected Quantity: <strong class="text-blue" style="font-size:14px;">${formatNum(expectedQty)}</strong> pcs</div>
        ${(ageConfig.enabled && ageInfo.isOverThreshold) ? `
          <div class="alert alert-warning" style="margin-top:8px; padding:8px 12px; font-size:12px; font-weight:600; display:flex; align-items:center; gap:8px; border-radius:6px; background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.3); color:#b45309;">
            <span style="font-size:16px;">⏳</span>
            <span><strong>Production Aging Alert:</strong> This batch is <strong>${ageInfo.ageDays} days old</strong> from production date (${ageInfo.formattedDate}), exceeding the ${ageInfo.thresholdDays}-day audit alert threshold!</span>
          </div>
        ` : ''}
        ${existingRec ? `<div class="text-xs text-amber font-bold mt-1">⚠️ Previously verified at ${formatDate(existingRec.scannedAt)} (Count: ${formatNum(existingRec.countedQty)}) — Updating record</div>` : ''}
      `;
    }

    if (ageConfig.enabled) {
      if (ageInfo.isOverThreshold) {
        if (ageConfig.soundAlert) playAudioTone('warning');
        showToast(`⏳ Age Alert: Batch ${batch.batchNo} is ${ageInfo.ageDays} days old from production date (${ageInfo.formattedDate}) [Threshold: ${ageInfo.thresholdDays}d]`, 'warning', 5000);
      } else if (ageConfig.mode === 'always' && ageInfo.prodDateStr) {
        showToast(`📅 Batch ${batch.batchNo} Production Date: ${ageInfo.formattedDate} (${ageInfo.ageDays} days old)`, 'info', 3500);
      }
    }

    checkStageMismatch();
    calcVariancePreview();

    const modal = document.getElementById('modal-audit-verify');
    if (modal) modal.classList.remove('hidden');

    setTimeout(() => {
      if (countedQtyInput) {
        countedQtyInput.focus();
        countedQtyInput.select();
      }
    }, 150);
  }

  function checkStageMismatch() {
    const exp = document.getElementById('v-expected-stage')?.value;
    const act = document.getElementById('v-physical-stage')?.value;
    const alertEl = document.getElementById('v-stage-mismatch-alert');
    if (alertEl) {
      if (exp && act && exp !== act) {
        alertEl.classList.remove('hidden');
      } else {
        alertEl.classList.add('hidden');
      }
    }
  }

  function calcVariancePreview() {
    const exp = Number(document.getElementById('v-expected-qty')?.value || 0);
    const counted = Number(document.getElementById('v-counted-qty')?.value || 0);
    const diff = counted - exp;
    const previewEl = document.getElementById('v-variance-preview');
    if (previewEl) {
      if (diff === 0) {
        previewEl.innerHTML = `<span class="text-success font-bold">✅ Exact match (0 variance)</span>`;
      } else if (diff < 0) {
        previewEl.innerHTML = `<span class="text-danger font-bold">⚠️ Shortage: ${formatNum(diff)} pcs</span>`;
      } else {
        previewEl.innerHTML = `<span class="text-warning font-bold">⚠️ Excess: +${formatNum(diff)} pcs</span>`;
      }
    }
  }

  function saveBatchVerification() {
    const session = getActiveSession();
    if (!session) return;

    const batchId = document.getElementById('v-batch-id').value;
    const batchNo = document.getElementById('v-batch-no').value;
    const jmrefNo = document.getElementById('v-jmref').value;
    const partNo = document.getElementById('v-partno').value;
    const expectedQty = Number(document.getElementById('v-expected-qty').value || 0);
    const expectedStage = document.getElementById('v-expected-stage').value;
    const scannedStage = (session && session.stageScope && session.stageScope !== 'all') ? session.stageScope : document.getElementById('v-physical-stage').value;
    const countedQty = Number(document.getElementById('v-counted-qty').value || 0);
    const rackLocation = (document.getElementById('v-rack-location').value || '').trim();
    if (rackLocation) {
      pinnedRackLocation = rackLocation;
    }
    const auditorName = (document.getElementById('v-auditor-name').value || '').trim() || (currentUser ? (currentUser.name || currentUser.username) : '') || session.auditorName || 'Auditor';
    const notes = (document.getElementById('v-audit-notes').value || '').trim();

    const varianceQty = countedQty - expectedQty;
    let verificationStatus = 'verified_match';
    if (scannedStage !== expectedStage) {
      verificationStatus = 'stage_mismatch';
    } else if (varianceQty !== 0) {
      verificationStatus = 'verified_variance';
    }

    const batch = DB.Batches.find(batchId);
    if (batch && batch.status === 'missing') {
      const reactivatedStatus = (scannedStage === 'store' || batch.currentStage === 'store') ? 'completed' : 'active';
      const reactivatePayload = {
        status: reactivatedStatus,
        isArchived: false,
        missingResolvedAt: new Date().toISOString()
      };
      if (typeof DB.Batches.updateAsync === 'function') {
        DB.Batches.updateAsync(batch.id, reactivatePayload).catch(console.warn);
      } else {
        DB.Batches.update(batch.id, reactivatePayload);
      }
      showToast(`⚡ Missing Batch ${batch.batchNo} located & reactivated to ${reactivatedStatus === 'completed' ? 'Completed (Store)' : 'Active'}!`, 'info', 4000);
    }
    const ageConfig = getAuditProdAgeConfig();
    const ageInfo = getBatchProductionAge(batch, ageConfig.thresholdDays);

    // Check existing record
    const existingRec = DB.AuditRecords.bySession(session.id).find(r => r.batchId === batchId);
    let recordObj = null;

    if (existingRec) {
      recordObj = {
        ...existingRec,
        scannedStage,
        expectedStage,
        expectedQty,
        countedQty,
        varianceQty,
        verificationStatus,
        rackLocation,
        scannedBy: auditorName,
        scannedAt: new Date().toISOString(),
        productionDate: ageInfo.prodDateStr,
        productionAgeDays: ageInfo.ageDays,
        ageAlert: ageInfo.isOverThreshold,
        notes
      };
      DB.AuditRecords.update(existingRec.id, recordObj);
    } else {
      recordObj = {
        sessionId: session.id,
        batchId,
        batchNo,
        jmrefNo,
        partNo,
        expectedStage,
        scannedStage,
        expectedQty,
        countedQty,
        varianceQty,
        verificationStatus,
        rackLocation,
        scannedBy: auditorName,
        scannedAt: new Date().toISOString(),
        productionDate: ageInfo.prodDateStr,
        productionAgeDays: ageInfo.ageDays,
        ageAlert: ageInfo.isOverThreshold,
        notes
      };
      DB.AuditRecords.insert(recordObj);
    }

    // Apply incremental metrics in O(1) (<0.05ms)
    applyScanToSessionMetrics(session, recordObj, existingRec);

    // Play tone feedback
    if (verificationStatus === 'verified_match') {
      playAudioTone('success');
      showToast(`Batch ${batchNo} verified successfully! (Exact match)`, 'success');
    } else {
      playAudioTone('warning');
      showToast(`Batch ${batchNo} recorded with ${verificationStatus === 'stage_mismatch' ? 'stage mismatch' : varianceQty + ' pcs variance'}!`, 'warning');
    }

    lastScannedBatch = {
      batch: batch || { batchNo, jmrefNo, partNo },
      record: recordObj,
      ageInfo: ageInfo
    };

    closeModal('modal-audit-verify');

    // Instant update without tearing down the entire page if on scanner tab
    if (activeTab === 'scanner') {
      updateScannerDomFast(session, lastScannedBatch.batch, recordObj);
    } else {
      render();
    }
  }

  async function deleteRecord(recId) {
    if (!confirm('Are you sure you want to remove this verification record?')) return;
    if (typeof DB !== 'undefined' && DB.isOnline && !DB.isOnline()) {
      showToast('Cloud Connection Required: Cannot delete verification record while offline.', 'error');
      return;
    }
    try {
      const session = getActiveSession();
      if (DB.AuditRecords.removeAsync) {
        await DB.AuditRecords.removeAsync(recId);
      } else {
        DB.AuditRecords.remove(recId);
      }
      if (session) {
        delete cachedExpectedBatchesBySession[session.id];
      }
      showToast('Verification record removed', 'info');
      render();
    } catch (err) {
      console.error('Delete audit record error:', err);
      showToast('Failed to delete verification record: ' + (err.message || err), 'error');
    }
  }

  // ── Session Lifecycle Actions ──────────────────────────────
  function onAuditScopeChange(scopeVal) {
    const stageSelect = document.getElementById('new-audit-stage');
    const lockBadge = document.getElementById('new-audit-stage-lock-badge');
    const stageHelp = document.getElementById('new-audit-stage-help');
    const scopeNote = document.getElementById('new-audit-scope-note');

    if (!stageSelect) return;

    if (scopeVal === 'all') {
      stageSelect.value = 'all';
      stageSelect.disabled = true;
      stageSelect.style.background = 'var(--bg-glass-hover)';
      if (lockBadge) {
        lockBadge.innerHTML = '🔒 Locked to Full Factory';
        lockBadge.className = 'badge badge-gray text-xs';
      }
      if (stageHelp) stageHelp.textContent = 'Audit stage is locked to all stages for full factory audit.';
      if (scopeNote) scopeNote.textContent = 'Full factory audit covers all active WIP stages plus finished goods store.';
    } else if (scopeVal === 'store') {
      stageSelect.value = 'store';
      stageSelect.disabled = true;
      stageSelect.style.background = 'var(--bg-glass-hover)';
      if (lockBadge) {
        lockBadge.innerHTML = '🔒 Locked to Store';
        lockBadge.className = 'badge badge-teal text-xs';
      }
      if (stageHelp) stageHelp.textContent = 'Audit stage is locked to Finished Goods Store only.';
      if (scopeNote) scopeNote.textContent = 'Store audit covers finished goods inventory ready for sale.';
    } else if (scopeVal === 'single') {
      stageSelect.disabled = false;
      stageSelect.style.background = 'var(--bg-card)';
      if (stageSelect.value === 'all') stageSelect.value = 'visual';
      const stageName = STAGE_LABELS[stageSelect.value] || stageSelect.value;
      if (lockBadge) {
        lockBadge.innerHTML = `🔓 Unlocked (${stageName})`;
        lockBadge.className = 'badge badge-blue text-xs';
      }
      if (stageHelp) stageHelp.textContent = 'Select the specific WIP stage/department to audit.';
      if (scopeNote) scopeNote.textContent = 'Audit will be restricted to the specific department chosen on the right.';
      stageSelect.focus();
    } else {
      // Direct stage selected
      stageSelect.value = scopeVal;
      stageSelect.disabled = true;
      stageSelect.style.background = 'var(--bg-glass-hover)';
      const stageName = STAGE_LABELS[scopeVal] || scopeVal;
      if (lockBadge) {
        lockBadge.innerHTML = `🔒 Locked to ${stageName}`;
        lockBadge.className = 'badge badge-amber text-xs';
      }
      if (stageHelp) stageHelp.textContent = `Audit stage is locked to ${stageName} based on selected audit scope.`;
      if (scopeNote) scopeNote.textContent = `Only batches currently registered at ${stageName} will be in scope.`;
    }
  }

  function onAuditStageChange(stageVal) {
    const lockBadge = document.getElementById('new-audit-stage-lock-badge');
    const stageHelp = document.getElementById('new-audit-stage-help');
    const stageName = STAGE_LABELS[stageVal] || stageVal;
    if (lockBadge) {
      lockBadge.innerHTML = `🔓 Unlocked (${stageName})`;
      lockBadge.className = 'badge badge-blue text-xs';
    }
    if (stageHelp) {
      stageHelp.textContent = `Session will be locked to ${stageName} when created.`;
    }
  }

  function openNewSessionModal() {
    const modal = document.getElementById('modal-audit-new-session');
    if (modal) {
      modal.classList.remove('hidden');
      const scopeEl = document.getElementById('new-audit-scope');
      if (scopeEl) {
        onAuditScopeChange(scopeEl.value);
      }
    }
  }

  async function submitNewSession() {
    const title = (document.getElementById('new-audit-title')?.value || '').trim();
    const scopeVal = document.getElementById('new-audit-scope')?.value || 'all';
    const stageSelect = document.getElementById('new-audit-stage');
    const stageVal = stageSelect ? stageSelect.value : 'all';
    const currentUser = getCurrentUser();
    const auditorName = (document.getElementById('new-audit-auditor')?.value || '').trim() || (currentUser ? (currentUser.name || currentUser.username) : '') || 'Auditor';
    const startedAt = document.getElementById('new-audit-date')?.value || new Date().toISOString().slice(0, 10);
    const notes = (document.getElementById('new-audit-notes')?.value || '').trim();

    if (!title) {
      showToast('Please enter an audit session title', 'warning');
      return;
    }

    let stageScope = 'all';
    if (scopeVal === 'all') {
      stageScope = 'all';
    } else if (scopeVal === 'single') {
      stageScope = stageVal || 'visual';
    } else if (scopeVal === 'store') {
      stageScope = 'store';
    } else {
      stageScope = scopeVal;
    }

    const sessionObj = {
      title,
      stageScope,
      auditorName,
      userId: currentUser ? (currentUser.userId || currentUser.id) : null,
      createdBy: currentUser ? (currentUser.username || currentUser.name) : 'Admin',
      status: 'in_progress',
      startedAt: new Date(startedAt).toISOString(),
      createdAt: new Date().toISOString(),
      completedAt: null,
      notes
    };

    try {
      const newRec = typeof DB.AuditSessions.insertAsync === 'function'
        ? await DB.AuditSessions.insertAsync(sessionObj)
        : DB.AuditSessions.insert(sessionObj);
      currentSessionId = newRec.id;
      const userKey = getCurrentUserKey();
      try { localStorage.setItem(`jmpl_audit_active_session_${userKey}`, currentSessionId); } catch (e) {}
      pinnedAuditingStage = stageScope !== 'all' ? stageScope : 'auto';

      if (typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchBySession === 'function') {
        DB.AuditRecords.fetchBySession(currentSessionId);
      }

      closeModal('modal-audit-new-session');
      showToast('New stock audit session started and synced online!', 'success');
      render();
    } catch (err) {
      console.error('Start audit session error:', err);
      showToast('Could not start audit session online: ' + (err.message || err), 'error');
    }
  }

  let isFinalizingSession = false;

  function toSnapshotBatchEntry(b, session, batchQtyMap) {
    return {
      id: b.id,
      batchNo: b.batchNo || '',
      jmrefNo: b.jmrefNo || '',
      partNo: b.partNo || '',
      currentStage: b.currentStage || session.stageScope || '',
      status: b.status || 'active',
      initialQty: Number(b.initialQty) || 0,
      expectedQty: Number(b.expectedQty != null ? b.expectedQty : (batchQtyMap[b.id] != null ? batchQtyMap[b.id] : getBatchExpectedQty(b))) || 0,
      productionDate: b.productionDate || '',
      internalBatchNo: b.internalBatchNo || null
    };
  }

  async function finalizeSession(sessionId) {
    if (isFinalizingSession) return;
    const session = DB.AuditSessions.find(sessionId);
    if (!session) return;

    // Force recompute live metrics right before closing to capture the exact current state
    const metrics = getSessionMetrics(session, true);
    const sessionCache = cachedExpectedBatchesBySession[session.id];
    const expectedBatches = (sessionCache && sessionCache.expectedBatches) ? sessionCache.expectedBatches : getSessionExpectedBatches(session);
    const batchQtyMap = (sessionCache && sessionCache.batchQtyMap) ? sessionCache.batchQtyMap : {};

    const confirmMsg = `Are you sure you want to finalize and close "${session.title}"?\n\n` +
      `• Total Expected: ${metrics.expectedBatches} batches (${formatNum(metrics.expectedQty)} pcs)\n` +
      `• Total Verified: ${metrics.verifiedBatches} batches (${formatNum(metrics.verifiedQty)} pcs)\n` +
      `• Total Missing: ${metrics.missingBatches} batches (${formatNum(metrics.missingQty)} pcs)\n` +
      `• Count Variance: ${metrics.netVarianceQty} pcs (₹${Math.round(metrics.netVarianceValue)})\n` +
      (metrics.stageMismatches > 0 ? `• Stage Mismatches: ${metrics.stageMismatches} batches found in different stage\n` : '') +
      `\nOnce finalized, verification scanning is locked, and the current status and count are permanently recorded. New batches produced later will not be added to this session.`;

    if (!confirm(confirmMsg)) return;

    isFinalizingSession = true;
    const completedAt = new Date().toISOString();

    const snapshotExpectedEntries = expectedBatches.map(b => toSnapshotBatchEntry(b, session, batchQtyMap));
    const snapshotMissingEntries = (metrics.missingList || []).map(b => toSnapshotBatchEntry(b, session, batchQtyMap));

    const safeMetricNum = (v) => (typeof v === 'number' && Number.isFinite(v)) ? v : (Number.isFinite(Number(v)) ? Number(v) : 0);

    // Snapshot clean metrics (all guaranteed finite numbers)
    const cleanMetrics = {
      expectedBatches: safeMetricNum(metrics.expectedBatches),
      expectedQty: safeMetricNum(metrics.expectedQty),
      verifiedBatches: safeMetricNum(metrics.verifiedBatches),
      verifiedQty: safeMetricNum(metrics.verifiedQty),
      exactMatches: safeMetricNum(metrics.exactMatches),
      varianceBatches: safeMetricNum(metrics.varianceBatches),
      stageMismatches: safeMetricNum(metrics.stageMismatches),
      missingBatches: safeMetricNum(metrics.missingBatches),
      missingQty: safeMetricNum(metrics.missingQty),
      netVarianceQty: safeMetricNum(metrics.netVarianceQty),
      netVarianceValue: safeMetricNum(metrics.netVarianceValue),
      pctComplete: safeMetricNum(metrics.pctComplete),
      inScopeVerified: safeMetricNum(metrics.inScopeVerified)
    };

    const updPayload = {
      status: 'completed',
      completedAt: completedAt,
      snapshotAt: completedAt,
      metrics: cleanMetrics,
      snapshotExpectedBatches: [],
      snapshotMissingList: [],
      snapshotExpectedCompact: null,
      snapshotMissingCompact: null,
      snapshotMissingIdsCompact: null,
      snapshotPartial: false,
      snapshotTruncated: false
    };

    // Use legacy object arrays only for small sessions (<= 300 total items);
    // for larger sessions, encode expected batches as a single compact JSON tuple string
    // and store missing batch IDs as a tiny ID list (avoids duplicating all batch data and stays well under Firestore 1 MiB & 40k index limits).
    const totalEntries = snapshotExpectedEntries.length + snapshotMissingEntries.length;
    if (totalEntries <= 300) {
      updPayload.snapshotExpectedBatches = snapshotExpectedEntries;
      updPayload.snapshotMissingList = snapshotMissingEntries;
    } else {
      updPayload.snapshotExpectedCompact = encodeSnapshotCompact(snapshotExpectedEntries);
      updPayload.snapshotMissingIdsCompact = JSON.stringify(snapshotMissingEntries.map(b => b.id).filter(Boolean));
    }

    // Strict Firestore size guard accounting for existing session fields + protobuf overhead
    if (estimateFirestoreBytes({ ...session, ...updPayload }) > 650000) {
      if (updPayload.snapshotExpectedBatches.length > 0 || updPayload.snapshotMissingList.length > 0) {
        updPayload.snapshotExpectedBatches = [];
        updPayload.snapshotMissingList = [];
        updPayload.snapshotExpectedCompact = encodeSnapshotCompact(snapshotExpectedEntries);
        updPayload.snapshotMissingIdsCompact = JSON.stringify(snapshotMissingEntries.map(b => b.id).filter(Boolean));
      }
      if (estimateFirestoreBytes({ ...session, ...updPayload }) > 650000) {
        updPayload.snapshotExpectedCompact = null;
        updPayload.snapshotMissingIdsCompact = null;
        updPayload.snapshotMissingCompact = encodeSnapshotCompact(snapshotMissingEntries);
        updPayload.snapshotPartial = true;
      }
      if (estimateFirestoreBytes({ ...session, ...updPayload }) > 650000) {
        updPayload.snapshotMissingCompact = null;
        updPayload.snapshotTruncated = true;
      }
    }

    try {
      if (typeof DB.AuditSessions.updateAsync === 'function') {
        await DB.AuditSessions.updateAsync(sessionId, updPayload);
      } else {
        DB.AuditSessions.update(sessionId, updPayload);
      }

      delete cachedExpectedBatchesBySession[sessionId];

      showToast('Audit session closed and finalized! Current status & count permanently recorded. ✅', 'success');
      render();

      // Check for stage mismatches and prompt for Plant Head Stage Realignment
      const records = DB.AuditRecords.bySession(sessionId);
      const unrealigned = records.filter(r => (r.verificationStatus === 'stage_mismatch' || (r.scannedStage && r.expectedStage && r.scannedStage !== r.expectedStage)) && !r.stageRealigned);
      if (unrealigned.length > 0) {
        setTimeout(() => {
          if (confirm(`Audit Finalized!\n\nThere are ${unrealigned.length} batch(es) physically verified in different stages than recorded in the system.\n\nWould you like to open Plant Head Sign-Off to Sync Physical Floor Stages now?`)) {
            openStageRealignmentModal(sessionId);
          }
        }, 350);
      }
    } catch (err) {
      console.error('Finalize audit session error:', err);
      showToast('Could not finalize audit session online: ' + (err.message || err), 'error');
    } finally {
      isFinalizingSession = false;
    }
  }

  async function reopenSession(sessionId) {
    if (!confirm('Re-open this audit session? All previously scanned batches will be kept so you can continue from where you stopped.')) return;
    try {
      const session = DB.AuditSessions.find(sessionId);
      const updPayload = {
        status: 'in_progress',
        completedAt: null,
        snapshotAt: null,
        snapshotExpectedBatches: [],
        snapshotMissingList: [],
        snapshotExpectedCompact: null,
        snapshotMissingCompact: null,
        snapshotMissingIdsCompact: null,
        snapshotPartial: false,
        snapshotTruncated: false
      };
      if (typeof DB.AuditSessions.updateAsync === 'function') {
        await DB.AuditSessions.updateAsync(sessionId, updPayload);
      } else {
        DB.AuditSessions.update(sessionId, updPayload);
      }
      delete cachedExpectedBatchesBySession[sessionId];
      currentSessionId = sessionId;
      pinnedAuditingStage = (session && session.stageScope && session.stageScope !== 'all') ? session.stageScope : 'auto';
      const userKey = getCurrentUserKey();
      try { localStorage.setItem(`jmpl_audit_active_session_${userKey}`, currentSessionId); } catch (e) {}
      if (typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchBySession === 'function') {
        await DB.AuditRecords.fetchBySession(sessionId);
      }
      showToast('Audit session reopened! All previously scanned batches preserved.', 'success');
      render();
    } catch (err) {
      console.error('Reopen audit session error:', err);
      showToast('Could not re-open audit session online: ' + (err.message || err), 'error');
    }
  }

  async function deleteSession(sessionId) {
    if (!confirm('Are you sure you want to delete this entire audit session and its verification records?')) return;
    if (typeof DB !== 'undefined' && DB.isOnline && !DB.isOnline()) {
      showToast('Cloud Connection Required: Cannot delete audit session while offline.', 'error');
      return;
    }

    try {
      if (DB.AuditRecords && typeof DB.AuditRecords.stopSessionListener === 'function') {
        DB.AuditRecords.stopSessionListener();
      }
      const cloudIds = (DB.AuditRecords && typeof DB.AuditRecords.fetchSessionCloudIds === 'function')
        ? await DB.AuditRecords.fetchSessionCloudIds(sessionId)
        : [];
      const localIds = (DB.AuditRecords.bySession(sessionId) || []).map(r => r.id);
      const allRecIds = Array.from(new Set([...localIds, ...cloudIds]));

      const ops = allRecIds.map(id => ({ type: 'delete', table: 'auditRecords', id }));
      ops.push({ type: 'delete', table: 'auditSessions', id: sessionId });

      if (typeof DB.commitBatchAsync === 'function') {
        await DB.commitBatchAsync(ops);
      } else {
        for (const id of allRecIds) {
          await DB.AuditRecords.removeAsync(id);
        }
        await DB.AuditSessions.removeAsync(sessionId);
      }

      delete cachedExpectedBatchesBySession[sessionId];
      if (currentSessionId === sessionId) {
        currentSessionId = null;
        const userKey = getCurrentUserKey();
        try { localStorage.removeItem(`jmpl_audit_active_session_${userKey}`); } catch (e) {}
      }
      showToast(`Audit session deleted (${allRecIds.length} verification record${allRecIds.length === 1 ? '' : 's'} cleaned up)`, 'info');
      render();
    } catch (err) {
      console.error('Delete audit session error:', err);
      showToast('Failed to delete audit session: ' + (err.message || err), 'error');
    }
  }

  function switchSession(sessId) {
    if (!sessId) return;
    currentSessionId = sessId;
    const userKey = getCurrentUserKey();
    try {
      localStorage.setItem(`jmpl_audit_active_session_${userKey}`, sessId);
    } catch (e) {}

    const sess = DB.AuditSessions.find(sessId);
    if (sess && sess.stageScope && sess.stageScope !== 'all') {
      pinnedAuditingStage = sess.stageScope;
    } else {
      pinnedAuditingStage = 'auto';
    }

    if (typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchBySession === 'function') {
      DB.AuditRecords.fetchBySession(sessId).then(() => {
        render();
      }).catch(() => render());
    } else {
      render();
    }
  }

  function switchTab(tabKey) {
    activeTab = tabKey;
    verifiedCurrentPage = 1;
    missingCurrentPage = 1;
    render();
  }

  function filterVerifiedSearch(val) {
    verifiedSearch = val;
    verifiedCurrentPage = 1;
    render();
    const inp = document.getElementById('audit-verified-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }

  function filterVerifiedStatus(val) {
    verifiedStatusFilter = val;
    verifiedCurrentPage = 1;
    render();
  }

  function filterMissingSearch(val) {
    missingSearch = val;
    missingCurrentPage = 1;
    render();
    const inp = document.getElementById('audit-missing-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }

  function filterMissingStage(val) {
    missingStageFilter = val;
    missingCurrentPage = 1;
    render();
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add('hidden');
  }

  // ── Sync Missing Batches Status (Audit Discrepancies vs Post-Audit Transactions) ──
  async function syncMissingBatchesStatus() {
    if (typeof showToast === 'function') {
      showToast('Analyzing stock audit discrepancy batches...', 'info', 2000);
    }

    if (typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.fetchAll === 'function') {
      try { await DB.AuditRecords.fetchAll(); } catch (e) {}
    }
    if (typeof DB !== 'undefined' && DB.Batches && typeof DB.Batches.fetchMissingBatchesFromCloud === 'function') {
      try { await DB.Batches.fetchMissingBatchesFromCloud(); } catch (e) {}
    }

    const allSessions = DB.AuditSessions.all();
    const allRecords = DB.AuditRecords.all();
    const stageRecs = DB.StageRecords.all();
    const lossRecs = DB.LossTracker.all();
    const rejRecs = DB.RejectionTracker.all();
    const recheckRecs = DB.RecheckTracker ? DB.RecheckTracker.all() : [];
    const salesRecs = DB.Sales ? DB.Sales.all() : [];

    const missingBatchMap = new Map();
    allSessions.forEach(sess => {
      const sMetrics = getSessionMetrics(sess);
      const snapMissing = sess.status === 'completed' ? getSessionSnapshotMissing(sess) : [];
      const mList = snapMissing.length > 0 ? snapMissing : (sMetrics.missingList || []);
      mList.forEach(b => {
        const id = b.id;
        if (!id) return;
        const cutoff = sess.completedAt || sess.startedAt || b.createdAt || '';
        if (!missingBatchMap.has(id)) {
          missingBatchMap.set(id, { batch: b, latestCutoff: cutoff });
        } else {
          const entry = missingBatchMap.get(id);
          if (cutoff > entry.latestCutoff) {
            entry.latestCutoff = cutoff;
          }
        }
      });
    });

    const verifiedBatchIds = new Set(allRecords.map(r => r.batchId).filter(Boolean));
    const verifiedBatchNos = new Set(allRecords.map(r => (r.batchNo || '').trim().toLowerCase()));

    let markedMissingCount = 0;
    let keptActiveCount = 0;
    let reactivatedCount = 0;

    for (const [batchId, { batch: rawB, latestCutoff }] of missingBatchMap.entries()) {
      const currentBatch = DB.Batches.find(batchId) || rawB;
      const cleanNo = (currentBatch.batchNo || '').trim().toLowerCase();

      // If verified on floor in any audit session
      if (verifiedBatchIds.has(batchId) || verifiedBatchNos.has(cleanNo)) {
        if (currentBatch.status === 'missing') {
          const targetStatus = (currentBatch.currentStage === 'store') ? 'completed' : 'active';
          if (typeof DB.Batches.updateAsync === 'function') {
            await DB.Batches.updateAsync(batchId, { status: targetStatus, isArchived: false, missingResolvedAt: new Date().toISOString() });
          } else {
            DB.Batches.update(batchId, { status: targetStatus, isArchived: false, missingResolvedAt: new Date().toISOString() });
          }
          reactivatedCount++;
        }
        continue;
      }

      // Check transactions after cutoff
      const cutoffDate = latestCutoff ? latestCutoff.slice(0, 10) : '';
      const hasPostStage = stageRecs.some(r => r.batchId === batchId && (
        (r.createdAt && latestCutoff && r.createdAt > latestCutoff) ||
        (r.date && cutoffDate && r.date > cutoffDate)
      ));
      const hasPostLoss = lossRecs.some(r => r.batchId === batchId && (
        (r.createdAt && latestCutoff && r.createdAt > latestCutoff) ||
        (r.date && cutoffDate && r.date > cutoffDate)
      ));
      const hasPostRej = rejRecs.some(r => r.batchId === batchId && (
        (r.createdAt && latestCutoff && r.createdAt > latestCutoff) ||
        (r.date && cutoffDate && r.date > cutoffDate)
      ));
      const hasPostRecheck = recheckRecs.some(r => r.batchId === batchId && (
        (r.createdAt && latestCutoff && r.createdAt > latestCutoff) ||
        (r.date && cutoffDate && r.date > cutoffDate)
      ));
      const hasPostSales = salesRecs.some(r => r.batchId === batchId && (
        (r.createdAt && latestCutoff && r.createdAt > latestCutoff) ||
        (r.date && cutoffDate && r.date > cutoffDate)
      ));

      const hasPostTx = hasPostStage || hasPostLoss || hasPostRej || hasPostRecheck || hasPostSales;

      if (hasPostTx) {
        if (currentBatch.status === 'missing') {
          const targetStatus = (currentBatch.currentStage === 'store') ? 'completed' : 'active';
          if (typeof DB.Batches.updateAsync === 'function') {
            await DB.Batches.updateAsync(batchId, { status: targetStatus, isArchived: false, missingResolvedAt: new Date().toISOString() });
          } else {
            DB.Batches.update(batchId, { status: targetStatus, isArchived: false, missingResolvedAt: new Date().toISOString() });
          }
          reactivatedCount++;
        } else {
          keptActiveCount++;
        }
      } else {
        if (currentBatch.status !== 'missing') {
          const payload = {
            status: 'missing',
            isArchived: true,
            missingMarkedAt: new Date().toISOString(),
            missingNotes: 'Stock Audit Discrepancy (Cutoff: ' + (latestCutoff || 'Session') + ')'
          };
          if (typeof DB.Batches.updateAsync === 'function') {
            await DB.Batches.updateAsync(batchId, payload);
          } else {
            DB.Batches.update(batchId, payload);
          }
          markedMissingCount++;
        } else {
          markedMissingCount++;
        }
      }
    }

    if (typeof showToast === 'function') {
      showToast(`⚡ Stock Audit Discrepancies Synced: ${markedMissingCount} Missing, ${keptActiveCount + reactivatedCount} Active (${reactivatedCount} reactivated).`, 'success', 5000);
    }
    render();
  }

  // ── Multi-Sheet Excel Export Engine ────────────────────────
  function exportCrossSessionMissingExcel(sessionId) {
    if (typeof XLSX === 'undefined') {
      showToast('Excel library (SheetJS) is not loaded', 'error');
      return;
    }

    const allSessions = DB.AuditSessions.all();
    const allRecords = DB.AuditRecords.all();
    const sessionMap = {};
    allSessions.forEach(s => { sessionMap[s.id] = s; });

    const masterMap = {};
    DB.Master.all().forEach(m => { masterMap[m.jmrefNo] = m; });

    const isConsolidated = (sessionId === 'all');
    let session = null;
    let rawMissing = [];

    if (isConsolidated) {
      session = {
        id: 'all',
        title: 'Factory-Wide All Sessions Consolidated Audit',
        stageScope: 'all',
        auditorName: 'Consolidated Cross-Session Reconciliation',
        status: 'completed',
        startedAt: allSessions[allSessions.length - 1]?.startedAt || new Date().toISOString()
      };

      const missingBatchMap = new Map();
      allSessions.forEach(sess => {
        const sMetrics = getSessionMetrics(sess);
        const snapMissing = sess.status === 'completed' ? getSessionSnapshotMissing(sess) : [];
        const mList = snapMissing.length > 0 ? snapMissing : (sMetrics.missingList || []);
        mList.forEach(b => {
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
      rawMissing = Array.from(missingBatchMap.values());
    } else {
      session = DB.AuditSessions.find(sessionId) || getActiveSession();
      if (!session) {
        showToast('No session selected for export', 'warning');
        return;
      }
      const metrics = getSessionMetrics(session);
      const snapMissing = session.status === 'completed' ? getSessionSnapshotMissing(session) : [];
      rawMissing = snapMissing.length > 0 ? snapMissing : (metrics.missingList || []);
    }

    // Index audit records
    const recordsByBatchId = new Map();
    const recordsByBatchNo = new Map();
    for (let i = 0; i < allRecords.length; i++) {
      const r = allRecords[i];
      if (!isConsolidated && r.sessionId === session.id) continue;
      if (r.batchId) {
        let list = recordsByBatchId.get(r.batchId);
        if (!list) { list = []; recordsByBatchId.set(r.batchId, list); }
        list.push(r);
      }
      if (r.batchNo) {
        const clean = String(r.batchNo).trim().toLowerCase();
        let list = recordsByBatchNo.get(clean);
        if (!list) { list = []; recordsByBatchNo.set(clean, list); }
        list.push(r);
      }
    }

    const enriched = rawMissing.map(b => {
      const bId = b.id;
      const cleanNo = String(b.batchNo || '').trim().toLowerCase();
      const matchesById = recordsByBatchId.get(bId) || [];
      const matchesByNo = recordsByBatchNo.get(cleanNo) || [];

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
      const hasStageMismatch = Boolean(latestRec && latestRec.scannedStage && b.currentStage && latestRec.scannedStage !== b.currentStage);

      const expQty = (b.expectedQty != null ? Number(b.expectedQty) : getBatchExpectedQty(b));
      const part = masterMap[b.jmrefNo] || {};
      const unitPrice = Number(part.salePrice || part.standardCost || 0);
      const deficitValue = expQty * unitPrice;

      return {
        batch: b,
        missingInSessions: b.missingInSessions || [session.title || session.id],
        expQty,
        unitPrice,
        deficitValue,
        isValidatedElsewhere,
        isActualMissing,
        hasStageMismatch,
        latestRec,
        latestSess
      };
    });

    const wb = XLSX.utils.book_new();

    const totalMissingInSession = enriched.length;
    const totalValidatedOther = enriched.filter(x => x.isValidatedElsewhere).length;
    const totalActualMissing = enriched.filter(x => x.isActualMissing).length;
    const totalActualMissingQty = enriched.filter(x => x.isActualMissing).reduce((s, x) => s + x.expQty, 0);
    const totalActualMissingVal = enriched.filter(x => x.isActualMissing).reduce((s, x) => s + x.deficitValue, 0);

    const sessionMetrics = (!isConsolidated && session) ? getSessionMetrics(session) : null;
    const totalExpBatches = isConsolidated ? allSessions.reduce((s, x) => s + (x.metrics?.expectedBatches || 0), 0) : (sessionMetrics?.expectedBatches || 0);
    const totalExpQty = isConsolidated ? allSessions.reduce((s, x) => s + (x.metrics?.expectedQty || 0), 0) : (sessionMetrics?.expectedQty || 0);
    const totalVerBatches = isConsolidated ? allRecords.length : (sessionMetrics?.verifiedBatches || 0);
    const totalVerQty = isConsolidated ? allRecords.reduce((s, r) => s + Number(r.countedQty || 0), 0) : (sessionMetrics?.verifiedQty || 0);

    // 1. Executive Summary Sheet
    const summaryData = [
      ['JANANI MOULDINGS PVT. LTD. - PHYSICAL STOCK AUDIT CROSS-SESSION REPORT'],
      ['Report Name:', isConsolidated ? 'Factory-Wide Master Missing Batches & Cross-Session Floor Validation' : 'Actual Missing Batches & Cross-Session Floor Validation'],
      ['Audit Session Title:', session.title || 'Stock Audit'],
      ['Audit Scope:', session.stageScope === 'all' ? 'All Factory Stages & Store' : (STAGE_LABELS[session.stageScope] || session.stageScope)],
      ['Session Auditor:', session.auditorName || '—'],
      ['Session Status:', session.status === 'in_progress' ? 'Active Floor Count' : 'Finalized / Closed'],
      ['Started At:', formatDate(session.startedAt)],
      ['Export Date & Time:', new Date().toLocaleString('en-IN')],
      [],
      ['RECONCILIATION SUMMARY METRIC', 'COUNT', 'QUANTITY (PCS)', 'FINANCIAL VALUE (INR)'],
      ['Total Expected Batches', totalExpBatches, totalExpQty, '—'],
      ['Total Verified on Floor in this Scope', totalVerBatches, totalVerQty, '—'],
      ['Missing / Unscanned Batches in Registered Scope', totalMissingInSession, rawMissing.reduce((s,b)=>s+(b.expectedQty != null ? Number(b.expectedQty) : getBatchExpectedQty(b)),0), '—'],
      ['Batches Validated in Other Audit Sessions', totalValidatedOther, enriched.filter(x=>x.isValidatedElsewhere).reduce((s,x)=>s+x.expQty,0), '—'],
      ['🚨 ACTUAL MISSING EVERYWHERE (Unscanned in All Sessions)', totalActualMissing, totalActualMissingQty, '₹' + Math.round(totalActualMissingVal)],
      ['Cross-Session Floor Recovery Rate %', (totalMissingInSession > 0 ? Math.round((totalValidatedOther/totalMissingInSession)*100) : 100) + '%', '—', '—']
    ];
    const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Executive Summary');

    // 2. Stage-Wise Missing Breakdown Sheet
    const stageSummaryHeaders = ['#', 'Stage Key', 'Stage Name', 'Missing in Session', 'Validated in Other Sessions', 'Actual Missing Everywhere', 'Actual Deficit Pieces', 'Financial Deficit Value (INR)', 'Cross-Session Resolution Rate %'];
    const STAGE_KEYS = ['store', 'waiting-visual', 'visual', 'gauge', 'quality', 'production', 'cryogenic', 'deflashing', 'waiting-trimming', 'trimming', 'post-curing'];
    
    const stageSummaryRows = STAGE_KEYS.map((stKey, idx) => {
      const inStage = enriched.filter(x => x.batch.currentStage === stKey);
      const valOther = inStage.filter(x => x.isValidatedElsewhere).length;
      const actMiss = inStage.filter(x => x.isActualMissing);
      const actMissQty = actMiss.reduce((s, x) => s + x.expQty, 0);
      const actMissVal = actMiss.reduce((s, x) => s + x.deficitValue, 0);
      const rate = inStage.length > 0 ? Math.round((valOther / inStage.length) * 100) : 100;

      return [
        idx + 1,
        stKey,
        STAGE_LABELS[stKey] || stKey,
        inStage.length,
        valOther,
        actMiss.length,
        actMissQty,
        Math.round(actMissVal),
        `${rate}%`
      ];
    });

    stageSummaryRows.push([
      '',
      'TOTAL',
      'All Registered Stages',
      totalMissingInSession,
      totalValidatedOther,
      totalActualMissing,
      totalActualMissingQty,
      Math.round(totalActualMissingVal),
      `${totalMissingInSession > 0 ? Math.round((totalValidatedOther/totalMissingInSession)*100) : 100}%`
    ]);

    const wsStageSummary = XLSX.utils.aoa_to_sheet([stageSummaryHeaders, ...stageSummaryRows]);
    XLSX.utils.book_append_sheet(wb, wsStageSummary, 'Stage-Wise Breakdown');

    // 3. Actual Missing Batches Sheet (Only Truly Missing)
    const actualMissingHeaders = isConsolidated 
      ? ['#', 'Batch No', 'Internal Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Batch Status', 'Expected Qty', 'Unscanned in Session(s)', 'Unit Price (INR)', 'Deficit Value (INR)', 'Batch Created Date', 'Cross-Session Status']
      : ['#', 'Batch No', 'Internal Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Batch Status', 'Expected Qty', 'Unit Price (INR)', 'Deficit Value (INR)', 'Batch Created Date', 'Cross-Session Status'];
    
    const actualMissingRows = enriched.filter(x => x.isActualMissing).map((x, i) => {
      const liveB = (typeof DB !== 'undefined' && DB.Batches) ? (DB.Batches.find(x.batch.id) || DB.Batches.find(x.batch.batchNo) || x.batch) : x.batch;
      const bStatus = liveB.status || x.batch.status;
      const row = [
        i + 1,
        x.batch.batchNo || '',
        x.batch.internalBatchNo != null ? x.batch.internalBatchNo : '',
        x.batch.jmrefNo || '',
        x.batch.partNo || '',
        STAGE_LABELS[x.batch.currentStage] || x.batch.currentStage || '',
        bStatus === 'missing' ? 'Missing (Audit Discrepancy)' : 'Active',
        x.expQty
      ];
      if (isConsolidated) {
        row.push((x.missingInSessions || []).join('; '));
      }
      row.push(
        x.unitPrice,
        Math.round(x.deficitValue),
        x.batch.productionDate || x.batch.createdAt || '',
        'ACTUAL MISSING (Unscanned in all audit sessions)'
      );
      return row;
    });
    const wsActualMissing = XLSX.utils.aoa_to_sheet([actualMissingHeaders, ...actualMissingRows]);
    XLSX.utils.book_append_sheet(wb, wsActualMissing, 'Actual Missing Everywhere');

    // 4. Validated in Other Sessions Sheet
    const valOtherHeaders = isConsolidated
      ? ['#', 'Batch No', 'Internal Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Batch Status', 'Expected Qty', 'Unscanned in Session(s)', 'Validated Session Title', 'Scanned Stage', 'Stage Location Shift?', 'Counted Qty', 'Variance Qty', 'Auditor Name', 'Scanned Date', 'Rack Location', 'Notes']
      : ['#', 'Batch No', 'Internal Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Batch Status', 'Expected Qty', 'Validated Session Title', 'Scanned Stage', 'Stage Location Shift?', 'Counted Qty', 'Variance Qty', 'Auditor Name', 'Scanned Date', 'Rack Location', 'Notes'];
    
    const valOtherRows = enriched.filter(x => x.isValidatedElsewhere).map((x, i) => {
      const liveB = (typeof DB !== 'undefined' && DB.Batches) ? (DB.Batches.find(x.batch.id) || DB.Batches.find(x.batch.batchNo) || x.batch) : x.batch;
      const bStatus = liveB.status || x.batch.status;
      const row = [
        i + 1,
        x.batch.batchNo || '',
        x.batch.internalBatchNo != null ? x.batch.internalBatchNo : '',
        x.batch.jmrefNo || '',
        x.batch.partNo || '',
        STAGE_LABELS[x.batch.currentStage] || x.batch.currentStage || '',
        bStatus === 'missing' ? 'Missing (Audit Discrepancy)' : 'Active',
        x.expQty
      ];
      if (isConsolidated) {
        row.push((x.missingInSessions || []).join('; '));
      }
      row.push(
        x.latestSess?.title || '',
        STAGE_LABELS[x.latestRec?.scannedStage] || x.latestRec?.scannedStage || '',
        x.hasStageMismatch ? 'YES (Stage Shift)' : 'NO (Same Stage)',
        x.latestRec?.countedQty || 0,
        x.latestRec?.varianceQty || 0,
        x.latestRec?.scannedBy || '',
        x.latestRec?.scannedAt || '',
        x.latestRec?.rackLocation || '',
        x.latestRec?.notes || ''
      );
      return row;
    });
    const wsValOther = XLSX.utils.aoa_to_sheet([valOtherHeaders, ...valOtherRows]);
    XLSX.utils.book_append_sheet(wb, wsValOther, 'Validated in Other Sessions');

    // 5. Complete Missing Batches Matrix
    const allMissingHeaders = isConsolidated
      ? ['#', 'Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Expected Qty', 'Unscanned in Session(s)', 'Cross-Session Audit Status', 'Validated Session', 'Scanned Stage', 'Counted Qty', 'Auditor', 'Deficit Value (INR)', 'Batch Creation Date']
      : ['#', 'Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Expected Qty', 'Cross-Session Audit Status', 'Validated Session', 'Scanned Stage', 'Counted Qty', 'Auditor', 'Deficit Value (INR)', 'Batch Creation Date'];
    
    const allMissingRows = enriched.map((x, i) => {
      const row = [
        i + 1,
        x.batch.batchNo || '',
        x.batch.jmrefNo || '',
        x.batch.partNo || '',
        STAGE_LABELS[x.batch.currentStage] || x.batch.currentStage || '',
        x.expQty
      ];
      if (isConsolidated) {
        row.push((x.missingInSessions || []).join('; '));
      }
      row.push(
        x.isActualMissing ? 'ACTUAL MISSING' : (x.hasStageMismatch ? 'VALIDATED (STAGE SHIFT)' : 'VALIDATED ELSEWHERE'),
        x.latestSess?.title || '—',
        x.latestRec?.scannedStage ? (STAGE_LABELS[x.latestRec.scannedStage]||x.latestRec.scannedStage) : '—',
        x.latestRec?.countedQty != null ? x.latestRec.countedQty : '—',
        x.latestRec?.scannedBy || '—',
        Math.round(x.deficitValue),
        x.batch.productionDate || x.batch.createdAt || ''
      );
      return row;
    });
    const wsAllMissing = XLSX.utils.aoa_to_sheet([allMissingHeaders, ...allMissingRows]);
    XLSX.utils.book_append_sheet(wb, wsAllMissing, 'Complete Missing Matrix');

    const fileName = isConsolidated 
      ? `JMPL_Factory_Wide_Consolidated_Missing_Batches_${new Date().toISOString().slice(0, 10)}.xlsx`
      : `JMPL_Cross_Session_Missing_Batches_${(session.title || 'Audit').replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast(`${isConsolidated ? 'Factory-Wide Master' : 'Cross-Session'} Missing Batches Excel Workbook exported successfully!`, 'success');
  }

  function exportAuditExcel(sessionId) {
    if (typeof XLSX === 'undefined') {
      showToast('Excel library (SheetJS) is not loaded', 'error');
      return;
    }

    const session = DB.AuditSessions.find(sessionId) || getActiveSession();
    if (!session) {
      showToast('No session selected for export', 'warning');
      return;
    }

    const metrics = getSessionMetrics(session);
    const records = DB.AuditRecords.bySession(session.id);
    const missingList = metrics.missingList || [];
    const allRecords = DB.AuditRecords.all();
    const allSessions = DB.AuditSessions.all();
    const sessionMap = {};
    allSessions.forEach(s => { sessionMap[s.id] = s; });

    const masterMap = {};
    DB.Master.all().forEach(m => { masterMap[m.jmrefNo] = m; });

    const wb = XLSX.utils.book_new();

    // 1. Executive Summary Sheet
    const summaryData = [
      ['JANANI MOULDINGS PVT. LTD. - PHYSICAL STOCK TAKING & AUDIT REPORT'],
      ['Session Title:', session.title || 'Stock Audit'],
      ['Audit Scope:', session.stageScope === 'all' ? 'All Factory Stages & Store' : (STAGE_LABELS[session.stageScope] || session.stageScope)],
      ['Status:', session.status === 'in_progress' ? 'In Progress' : 'Completed / Finalized'],
      ['Auditor Name:', session.auditorName || '—'],
      ['Audit Started At:', formatDate(session.startedAt)],
      ['Audit Completed At:', session.completedAt ? formatDate(session.completedAt) : '—'],
      ['Report Generated On:', new Date().toLocaleString('en-IN')],
      [],
      ['AUDIT METRIC', 'COUNT', 'QUANTITY (PCS)', 'NET VALUE (INR)'],
      ['Total Expected (Book Stock)', metrics.expectedBatches, metrics.expectedQty, '—'],
      ['Total Verified on Floor', metrics.verifiedBatches, metrics.verifiedQty, '—'],
      ['Exact Count Matches', metrics.exactMatches, '—', '—'],
      ['Count Variances (+/-)', metrics.varianceBatches, metrics.netVarianceQty, '₹' + Math.round(metrics.netVarianceValue)],
      ['Stage Location Mismatches', metrics.stageMismatches, '—', '—'],
      ['Missing / Unscanned Batches', metrics.missingBatches, metrics.missingQty, '₹' + Math.round(metrics.missingList.reduce((s,b) => s + ((b.expectedQty != null ? Number(b.expectedQty) : getBatchExpectedQty(b)) * (Number((masterMap[b.jmrefNo]||{}).salePrice)||0)), 0))],
      ['Audit Completion %', metrics.pctComplete + '%', '—', '—'],
      [],
      ['SIGNOFF & APPROVALS'],
      ['Stock Auditor Signature:', '_______________________', 'Date:', '______________'],
      ['Store Manager Signature:', '_______________________', 'Date:', '______________'],
      ['Plant Head Approval:', '_______________________', 'Date:', '______________']
    ];
    const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Audit Summary');

    // 2. Verified Batches Sheet
    const ageConfig = getAuditProdAgeConfig();
    const verifiedHeaders = ['#', 'Batch No', 'JMREF No', 'Part No', 'Production Date', 'Age (Days)', 'Aging Alert (> Threshold)', 'Expected Stage', 'Scanned Stage', 'Expected Qty', 'Counted Qty', 'Variance Qty', 'Status', 'Rack Location', 'Auditor', 'Timestamp', 'Notes'];
    const verifiedRows = records.map((r, i) => {
      let b = DB.Batches.find(r.batchId);
      let pDate = r.productionDate || (b ? (b.productionDate || b.createdAt || '') : '');
      let pAge = r.productionAgeDays;
      let isAging = r.ageAlert;
      if (pAge == null && b) {
        const info = getBatchProductionAge(b, ageConfig.thresholdDays);
        pDate = info.prodDateStr;
        pAge = info.ageDays;
        isAging = info.isOverThreshold;
      }
      return [
        i + 1,
        r.batchNo || '',
        r.jmrefNo || '',
        r.partNo || '',
        pDate ? String(pDate).slice(0, 10) : '—',
        pAge != null ? pAge : '—',
        isAging ? 'YES (OVER THRESHOLD)' : 'NO',
        STAGE_LABELS[r.expectedStage] || r.expectedStage || '',
        STAGE_LABELS[r.scannedStage] || r.scannedStage || '',
        r.expectedQty || 0,
        r.countedQty || 0,
        r.varianceQty || 0,
        r.verificationStatus === 'verified_match' ? 'Exact Match' : (r.verificationStatus === 'verified_variance' ? 'Qty Variance' : 'Stage Mismatch'),
        r.rackLocation || '',
        r.scannedBy || '',
        r.scannedAt || '',
        r.notes || ''
      ];
    });
    const wsVerified = XLSX.utils.aoa_to_sheet([verifiedHeaders, ...verifiedRows]);
    XLSX.utils.book_append_sheet(wb, wsVerified, 'Verified Batches');

    // 3. Missing Batches Sheet (with Cross-Session Validation)
    const missingHeaders = ['#', 'Batch No', 'JMREF No', 'Part No', 'Registered Stage', 'Expected Qty', 'Unit Price (INR)', 'Deficit Value (INR)', 'Cross-Session Audit Status', 'Validated Elsewhere In', 'Scanned Stage Elsewhere', 'Batch Creation Date'];
    const missingRows = missingList.map((b, i) => {
      const qty = (b.expectedQty != null ? Number(b.expectedQty) : getBatchExpectedQty(b));
      const part = masterMap[b.jmrefNo] || {};
      const price = Number(part.salePrice || part.standardCost || 0);
      const cleanNo = String(b.batchNo || '').trim().toLowerCase();
      const otherRecs = allRecords.filter(r => r.sessionId !== session.id && (r.batchId === b.id || (cleanNo && r.batchNo && String(r.batchNo).trim().toLowerCase() === cleanNo)));
      const otherRec = otherRecs[0];
      const otherSess = otherRec ? (sessionMap[otherRec.sessionId] || { title: otherRec.sessionId }) : null;

      let status = 'ACTUAL MISSING';
      if (otherRec) {
        status = (otherRec.scannedStage !== b.currentStage) ? 'VALIDATED (STAGE SHIFT)' : 'VALIDATED ELSEWHERE';
      }

      return [
        i + 1,
        b.batchNo || '',
        b.jmrefNo || '',
        b.partNo || '',
        STAGE_LABELS[b.currentStage] || b.currentStage || '',
        qty,
        price,
        Math.round(qty * price),
        status,
        otherSess?.title || '—',
        otherRec?.scannedStage ? (STAGE_LABELS[otherRec.scannedStage]||otherRec.scannedStage) : '—',
        b.productionDate || b.createdAt || ''
      ];
    });
    const wsMissing = XLSX.utils.aoa_to_sheet([missingHeaders, ...missingRows]);
    XLSX.utils.book_append_sheet(wb, wsMissing, 'Missing Batches');

    const fileName = `JMPL_Stock_Audit_${(session.title || 'Report').replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast('Comprehensive Audit Excel Workbook exported successfully!', 'success');
  }

  return {
    render,
    openNewSessionModal,
    submitNewSession,
    finalizeSession,
    reopenSession,
    deleteSession,
    switchSession,
    switchTab,
    handleScanSubmit,
    openCameraScanner,
    openVerificationModalForBatch,
    checkStageMismatch,
    calcVariancePreview,
    saveBatchVerification,
    deleteRecord,
    filterVerifiedSearch,
    filterVerifiedStatus,
    filterMissingSearch,
    filterMissingStage,
    filterMissingCrossStatus,
    openBatchAuditLineageModal,
    closeBatchAuditLineageModal,
    openStageRealignmentModal,
    submitStageRealignment,
    toggleRealignmentRow,
    toggleAllRealignmentRows,
    closeModal,
    syncMissingBatchesStatus,
    exportAuditExcel,
    exportCrossSessionMissingExcel,
    toggleRapidScan,
    updatePinnedRack,
    updateAuditingStage,
    onAuditScopeChange,
    onAuditStageChange,
    setSessionHistoryFilter,
    changePageVerified: (page) => { verifiedCurrentPage = page; render(); },
    changePageMissing: (page) => { missingCurrentPage = page; render(); },
    getAuditProdAgeConfig,
    getBatchProductionAge,
    getBatchExpectedQty,
    getSessionSnapshotExpected,
    getSessionSnapshotMissing,
    isExcludedAuditBatch,
    normalizeAuditDateStr,
    invalidateSessionCache: (sessionId) => {
      if (sessionId) delete cachedExpectedBatchesBySession[sessionId];
      else cachedExpectedBatchesBySession = {};
    }
  };
})();

if (typeof window !== 'undefined') {
  window.StockAuditModule = StockAuditModule;
}
