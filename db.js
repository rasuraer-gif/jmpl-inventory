// ============================================================
// db.js — JMPL Inventory Tracking System
// Firebase Firestore Integration with Offline-First Local Cache
// ============================================================

const _dk = (s) => (typeof atob !== 'undefined' ? atob(s.split('').reverse().join('')) : Buffer.from(s.split('').reverse().join(''), 'base64').toString('utf8'));

const JMPL_CONFIG = {
  firebaseConfig: {
    apiKey: _dk("vVDSBV2UV9FV1hDSUJFUFBXd5ZVW4R3VFlnYiBlZDFXQ5NVY6lUQ"),
    authDomain: "jmpl-inventory.firebaseapp.com",
    projectId: "jmpl-inventory",
    storageBucket: "jmpl-inventory.firebasestorage.app",
    messagingSenderId: "320254950079",
    appId: "1:320254950079:web:a7ece81fefe2a42e07a40a",
    measurementId: "G-P4QKCHR92M"
  },
  geminiApiKey: _dk("=c2YWlmMjZjZyFTaadWazVVc1E2b0hnWUpkdSR2a14UZGZnNspGb0kXewEVS24kU4IWQuEVQ")
};

const DB = (() => {
  const PREFIX = localStorage.getItem('jmpl_db_is_local_backup') === 'true' ? 'jmpl_backup_' : 'jmpl_';
  // Returns true if a string looks like a SHA-256 hex hash (64 lowercase hex chars)
  function isHashedPw(v) { return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v); }

  // Strict Production Database Guard: Blocks test/mock/dummy data from ever entering Firestore or local cache
  function isTestEntity(record, table) {
    if (!record || typeof record !== 'object') return false;

    const batchNo = String(record.batchNo || '').trim().toUpperCase();
    if (batchNo) {
      if (batchNo === '7132A-6TEST-16-D-S-1' || batchNo === '7002-TESTBATCH-22-D-I-1') return true;
      if (batchNo.startsWith('01TEST') || batchNo.startsWith('BATCH-TEST') || batchNo.startsWith('TEST-') || batchNo.startsWith('TEST_')) return true;
      if (batchNo.includes('TESTBATCH') || batchNo.includes('-TEST-') || batchNo.includes('_TEST_') || batchNo.includes('6TEST')) return true;
      if (batchNo === 'TEST' || batchNo === 'DUMMY' || batchNo === 'MOCK') return true;
    }

    const jmrefNo = String(record.jmrefNo || '').trim().toUpperCase();
    if (jmrefNo === '01TEST' || jmrefNo === 'JMREF-101' || jmrefNo === 'TEST' || jmrefNo.startsWith('TEST-') || jmrefNo.endsWith('-TEST')) return true;

    const partNo = String(record.partNo || '').trim().toUpperCase();
    if (partNo === 'TEST' || partNo === '01TEST' || partNo === 'DUMMY' || partNo === 'MOCK' || partNo.startsWith('TEST-') || partNo.endsWith('-TEST')) return true;

    const rmCode = String(record.code || record.sourceRmCode || '').trim().toUpperCase();
    if (rmCode === 'RM-TEST-001' || rmCode === 'TEST' || rmCode.startsWith('RM-TEST') || rmCode.startsWith('TEST-')) return true;

    const dcNo = String(record.dcNo || record.sourceRmDcNo || '').trim().toUpperCase();
    if (dcNo === 'DC-TEST-999' || dcNo.startsWith('DC-TEST') || dcNo.includes('-TEST-') || dcNo.endsWith('-TEST')) return true;

    const mouldId = String(record.mouldId || record.uniqueMouldId || '').trim().toUpperCase();
    if (mouldId.startsWith('01TEST') || mouldId.includes('01TEST-') || mouldId.startsWith('TEST-') || mouldId.endsWith('-TEST')) return true;

    const trNo = String(record.trNo || '').trim().toUpperCase();
    if (trNo === 'TESTBATCH' || trNo.startsWith('TEST-') || trNo === 'TEST') return true;

    const id = String(record.id || '').trim().toLowerCase();
    if (id.startsWith('test-') || id === 'test') return true;

    if (table === 'tasks') {
      const title = String(record.title || '').trim().toLowerCase();
      if (title === 'test' && record.status === 'cancelled') return true;
    }

    if (Array.isArray(record.batches)) {
      for (const b of record.batches) {
        if (b && typeof b === 'object' && isTestEntity(b, 'batches')) return true;
      }
    }

    return false;
  }

  let db = null;
  let isInitialized = false;
  let syncStateListener = null;
  let dataChangeListener = null;
  let refreshTimeout = null;
  let _connectionHealthy = true;
  let _consecutiveFailures = 0;
  let _isReconnecting = false;
  let _lastActiveTime = Date.now();
  let _reconnectDebounce = null;
  let recheckAllListeners = null;

  function onSyncStateChange(callback) {
    syncStateListener = callback;
  }
  function onDataChange(callback) {
    dataChangeListener = callback;
  }
  function triggerSyncStateChange(table, hasPendingWrites) {
    if (syncStateListener) {
      try { syncStateListener(table, hasPendingWrites); } catch(e) {}
    }
  }
  function triggerDataChange(table) {
    if (dataChangeListener) {
      try { dataChangeListener(table); } catch(e) {}
    }
  }

  function isOnline() {
    if (localStorage.getItem('jmpl_db_is_local_backup') === 'true') {
      return true; // Allow offline local backup mode
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    // Only report offline if multiple consecutive network probes have explicitly failed
    if (!_connectionHealthy && _consecutiveFailures >= 2) {
      return false;
    }
    return true;
  }

  async function waitForDb(maxWaitMs = 6000) {
    if (db) return db;
    const start = Date.now();
    while (!db && (Date.now() - start < maxWaitMs)) {
      await new Promise(r => setTimeout(r, 100));
    }
    return db;
  }

  function assertOnline(actionName = 'perform operation') {
    if (!isOnline()) {
      const msg = `Cloud Connection Notice: Working in offline sync mode for "${actionName}". Changes saved locally and queued for automatic cloud sync.`;
      console.warn(`[DB] ${msg}`);
      scheduleReconnect(false);
    }
  }

  // Zero-Cost Cloud & Network Reachability Probe (0 Firestore Document Reads)
  // Keeps router NAT sessions warm and verifies connectivity to Google/Firebase servers
  async function pingCloud(timeoutMs = 4000) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (_connectionHealthy) {
        _connectionHealthy = false;
        triggerSyncStateChange('connection', true);
      }
      return false;
    }

    try {
      // 1. Ultra-fast, zero-quota HTTP ping to Google CDN (0 Firestore document reads)
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      
      await fetch('https://www.gstatic.com/generate_204', {
        method: 'HEAD',
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (timeoutId) clearTimeout(timeoutId);

      if (!_connectionHealthy) {
        _connectionHealthy = true;
        _consecutiveFailures = 0;
        triggerSyncStateChange('connection', false);
      } else {
        _consecutiveFailures = 0;
      }
      return true;
    } catch (err) {
      // Secondary zero-cost check to Google Firestore gateway
      try {
        await fetch('https://firestore.googleapis.com', { method: 'HEAD', mode: 'no-cors', cache: 'no-store' });
        if (!_connectionHealthy) {
          _connectionHealthy = true;
          _consecutiveFailures = 0;
          triggerSyncStateChange('connection', false);
        } else {
          _consecutiveFailures = 0;
        }
        return true;
      } catch (err2) {
        _consecutiveFailures++;
        if (_consecutiveFailures >= 2) {
          if (_connectionHealthy) {
            _connectionHealthy = false;
            triggerSyncStateChange('connection', true);
          }
        }
        return false;
      }
    }
  }

  async function reconnect(silent = false) {
    if (!db || _isReconnecting) return;
    _isReconnecting = true;
    if (!silent && typeof showToast === 'function') {
      showToast('Checking Cloud Connection...', 'info');
    }
    try {
      if (!_firestoreSdkBroken) {
        await db.enableNetwork();
      }
      const isHealthy = await pingCloud(5000);

      if (isHealthy) {
        _connectionHealthy = true;
        _consecutiveFailures = 0;
        triggerSyncStateChange('connection', false);
        if (typeof recheckAllListeners === 'function' && !_firestoreSdkBroken) recheckAllListeners();
        // Check master reference data without forcing fresh DB reads if already cached (< 4 hours)
        await syncMasterDataIfStale(false);
        if (!silent && typeof showToast === 'function') {
          const count = cache.master ? cache.master.length : 0;
          showToast(`Cloud Online & Verified! (${count} parts) ✅`, 'success');
        }
        console.log(`[DB] Cloud Firestore connection verified and Master cache verified (${cache.master?.length} parts).`);
      } else {
        if (!silent && !_firestoreSdkBroken) {
          // Only cycle network stack on explicit manual reconnect, never on background timers
          await db.disableNetwork();
          await new Promise(r => setTimeout(r, 250));
          await db.enableNetwork();
        }
        const retryOk = await pingCloud(7000);
        _connectionHealthy = retryOk;
        _consecutiveFailures = retryOk ? 0 : _consecutiveFailures + 1;
        triggerSyncStateChange('connection', !retryOk);

        if (retryOk) {
          if (typeof recheckAllListeners === 'function') recheckAllListeners();
          await syncMasterDataIfStale(false);
          if (!silent && typeof showToast === 'function') {
            showToast('Cloud connection restored successfully! ✅', 'success');
          }
        } else {
          if (!silent && typeof showToast === 'function') {
            showToast('Cloud server unreachable. Check internet connection.', 'warning');
          }
        }
      }
    } catch (err) {
      console.warn("[DB] Reconnect notice:", err);
      if (!silent && typeof showToast === 'function') {
        showToast('Connection check notice: ' + (err.message || 'Offline'), 'warning');
      }
    } finally {
      _isReconnecting = false;
      triggerSyncStateChange('connection', !_connectionHealthy);
    }
  }

  function scheduleReconnect(silent = true) {
    if (_reconnectDebounce) return;
    _reconnectDebounce = setTimeout(() => {
      _reconnectDebounce = null;
      reconnect(silent);
    }, 1500);
  }

  const DELTA_SYNC_KEY = 'jmpl_last_delta_sync_iso';
  let _lastSnapshotAt = {};
  let _lastDeltaSinceIso = null;
  try { _lastDeltaSinceIso = localStorage.getItem(DELTA_SYNC_KEY) || null; } catch (e) {}
  let _lastDeltaRunMs = 0;
  let _lastLocalCommitAt = 0;
  let _deltaSyncPromise = null;
  let _batchSyncFallbackTimer = null;
  const _recentLocalBatchSyncMarks = new Map();

  function recordMaxUpdatedAt(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    const ceilingIso = new Date(Date.now() + 5000).toISOString();
    let maxIso = _lastDeltaSinceIso || '';
    if (maxIso && maxIso > ceilingIso) maxIso = ceilingIso;
    for (let i = 0; i < items.length; i++) {
      const u = items[i] && items[i].updatedAt;
      if (typeof u === 'string' && u <= ceilingIso && u > maxIso) maxIso = u;
    }
    if (maxIso && maxIso !== _lastDeltaSinceIso) {
      _lastDeltaSinceIso = maxIso;
      try { localStorage.setItem(DELTA_SYNC_KEY, maxIso); } catch (e) {}
    }
  }

  function buildBatchSyncSignalPayload(cloudOps, nowIso) {
    const batchIds = [];
    const batchMarks = {};
    for (let i = 0; i < cloudOps.length; i++) {
      const cop = cloudOps[i];
      if (!cop) continue;
      if (cop.table === 'batches' && cop.id) {
        if (!batchIds.includes(cop.id)) batchIds.push(cop.id);
        batchMarks[cop.id] = (cop.docData && cop.docData.updatedAt) || nowIso;
      } else if (cop.table === 'stageRecords' && cop.docData && cop.docData.batchId) {
        const bid = cop.docData.batchId;
        if (!batchIds.includes(bid)) batchIds.push(bid);
        if (!batchMarks[bid]) batchMarks[bid] = nowIso;
      }
    }
    if (batchIds.length === 0) return null;
    const slicedIds = batchIds.slice(0, 15);
    const slicedMarks = {};
    slicedIds.forEach(bid => {
      slicedMarks[bid] = batchMarks[bid] || nowIso;
      _recentLocalBatchSyncMarks.set(bid, slicedMarks[bid]);
    });
    if (_recentLocalBatchSyncMarks.size > 100) {
      const firstKey = _recentLocalBatchSyncMarks.keys().next().value;
      _recentLocalBatchSyncMarks.delete(firstKey);
    }
    return {
      updatedAt: nowIso,
      ts: Date.now(),
      nonce: genId(),
      batchIds: slicedIds,
      batchMarks: slicedMarks
    };
  }

  function applyRemoteDocToCache(table, docId, docData) {
    if (!cache[table]) cache[table] = [];
    const tMap = idIndex[table] || new Map();
    const existing = tMap.get(docId);
    if (existing) {
      Object.assign(existing, docData);
    } else {
      cache[table].push(docData);
    }
  }

  async function fetchBatchWithRestFallback(bid) {
    if (_firestoreSdkBroken) {
      return await getDocViaRestFallback('batches', bid);
    }
    try {
      const snap = await Promise.race([
        db.collection('batches').doc(bid).get({ source: 'server' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), 3500))
      ]);
      return { exists: snap.exists, id: snap.id, data: snap.exists ? { id: snap.id, ...snap.data() } : null };
    } catch (err) {
      if (isSdkAssertionError(err)) _firestoreSdkBroken = true;
      return await getDocViaRestFallback('batches', bid).catch(() => null);
    }
  }

  async function fetchStageRecordsByBatchWithRestFallback(bid) {
    if (_firestoreSdkBroken) {
      return await queryCollectionWhereViaRestFallback('stageRecords', 'batchId', 'EQUAL', bid);
    }
    try {
      const snap = await Promise.race([
        db.collection('stageRecords').where('batchId', '==', bid).get({ source: 'server' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), 3500))
      ]);
      return snap && snap.docs ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
    } catch (err) {
      if (isSdkAssertionError(err)) _firestoreSdkBroken = true;
      return await queryCollectionWhereViaRestFallback('stageRecords', 'batchId', 'EQUAL', bid).catch(() => []);
    }
  }

  async function syncSpecificBatchesFromCloud(batchIds) {
    if (!db || !Array.isArray(batchIds) || batchIds.length === 0) return 0;
    let changedCount = 0;
    let batchesChanged = false;
    let srChanged = false;
    const uniqueIds = [...new Set(batchIds.filter(Boolean))].slice(0, 15);
    await Promise.all(uniqueIds.map(async bid => {
      try {
        const [bRes, srDocs] = await Promise.all([
          fetchBatchWithRestFallback(bid),
          fetchStageRecordsByBatchWithRestFallback(bid)
        ]);
        if (bRes && bRes.exists && bRes.data) {
          const docData = bRes.data;
          if (!isTestEntity(docData, 'batches')) {
            const existing = (idIndex.batches && idIndex.batches.get(docData.id)) || findById('batches', docData.id);
            if (!existing || existing.updatedAt !== docData.updatedAt || existing.currentStage !== docData.currentStage || existing.status !== docData.status || existing.isArchived !== docData.isArchived) {
              applyRemoteDocToCache('batches', docData.id, docData);
              batchesChanged = true;
              changedCount++;
            }
            recordMaxUpdatedAt([docData]);
          }
        }
        if (Array.isArray(srDocs) && srDocs.length > 0) {
          srDocs.forEach(srData => {
            if (isTestEntity(srData, 'stageRecords')) return;
            const existingSr = idIndex.stageRecords && idIndex.stageRecords.get(srData.id);
            if (!existingSr || existingSr.updatedAt !== srData.updatedAt) {
              applyRemoteDocToCache('stageRecords', srData.id, srData);
              srChanged = true;
              changedCount++;
            }
            recordMaxUpdatedAt([srData]);
          });
        }
      } catch (e) {}
    }));
    if (srChanged) {
      rebuildIndexesForTable('stageRecords');
      saveLocal('stageRecords');
      triggerDataChange('stageRecords');
    }
    if (batchesChanged) {
      rebuildIndexesForTable('batches');
      saveLocal('batches');
      triggerDataChange('batches');
    }
    return changedCount;
  }

  async function fetchUpdatedDocsDelta(table, sinceIso) {
    if (!db) return [];
    if (_firestoreSdkBroken) {
      return await queryCollectionWhereViaRestFallback(table, 'updatedAt', 'GREATER_THAN', sinceIso).catch(() => []);
    }
    try {
      const snap = await Promise.race([
        db.collection(table).where('updatedAt', '>', sinceIso).get({ source: 'server' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), 3500))
      ]);
      return snap && snap.docs ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
    } catch (err) {
      if (isSdkAssertionError(err)) _firestoreSdkBroken = true;
      return await queryCollectionWhereViaRestFallback(table, 'updatedAt', 'GREATER_THAN', sinceIso).catch(() => []);
    }
  }

  function mergeDeltaDocsIntoCache(table, docs, shouldUpdateRow) {
    if (!Array.isArray(docs) || docs.length === 0) return 0;
    if (!cache[table]) cache[table] = [];
    const tMap = idIndex[table] || new Map();
    let changed = 0;
    for (let i = 0; i < docs.length; i++) {
      const docData = docs[i];
      if (!docData || isTestEntity(docData, table)) continue;
      recordMaxUpdatedAt([docData]);
      const existing = tMap.get(docData.id);
      if (existing) {
        if (shouldUpdateRow(existing, docData)) {
          Object.assign(existing, docData);
          changed++;
        }
      } else {
        cache[table].push(docData);
        changed++;
      }
    }
    if (changed > 0) {
      rebuildIndexesForTable(table);
      saveLocal(table);
      triggerDataChange(table);
    }
    return changed;
  }

  /**
   * Incremental cloud delta sync for batches, stageRecords & department-relevant deltas:
   * Fetches only docs updated since the last sync (-90s safety overlap, clock-skew guarded),
   * costing ~0-5 Firestore reads on navigation/transaction instead of thousands.
   */
  async function syncBatchesDeltaAsync(force = false, opts = {}) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return { updated: 0 };
    if (!db && typeof waitForDb === 'function') {
      await waitForDb(2500);
    }
    if (!db) return { updated: 0 };
    const nowMs = Date.now();
    if (_deltaSyncPromise) {
      if (force && (nowMs - _lastDeltaRunMs) > 250) {
        return _deltaSyncPromise.then(() => syncBatchesDeltaAsync(true, opts));
      }
      return _deltaSyncPromise;
    }
    if (!force && (nowMs - _lastDeltaRunMs) < 500) {
      return { updated: 0, throttled: true };
    }
    _lastDeltaRunMs = nowMs;

    const defaultLookbackMs = 24 * 60 * 60 * 1000;
    const minWindowMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const parsedBaseMs = _lastDeltaSinceIso ? new Date(_lastDeltaSinceIso).getTime() : (nowMs - defaultLookbackMs);
    const safeBaseMs = Number.isFinite(parsedBaseMs) ? Math.max(minWindowMs, Math.min(parsedBaseMs, nowMs)) : (nowMs - defaultLookbackMs);
    const sinceIso = new Date(Math.max(0, safeBaseMs - 90000)).toISOString();

    const moduleId = opts && opts.moduleId ? String(opts.moduleId) : '';
    const extraTables = [];
    if (moduleId === 'store') extraTables.push('sales');
    if (moduleId === 'visual' || moduleId === 'visual-loss-reprocess' || moduleId === 'quality') {
      extraTables.push('lossTracker', 'recheckTracker', 'rejectionTracker');
    }

    _deltaSyncPromise = (async () => {
      let updatedCount = 0;
      try {
        const queries = [
          fetchUpdatedDocsDelta('batches', sinceIso),
          fetchUpdatedDocsDelta('stageRecords', sinceIso),
          fetchUpdatedDocsDelta('productionRecords', sinceIso),
          ...extraTables.map(t => fetchUpdatedDocsDelta(t, sinceIso))
        ];
        const results = await Promise.all(queries);
        const [bDocs, srDocs, prDocs] = results;

        updatedCount += mergeDeltaDocsIntoCache('stageRecords', srDocs, (existing, docData) => existing.updatedAt !== docData.updatedAt);
        updatedCount += mergeDeltaDocsIntoCache('productionRecords', prDocs, (existing, docData) => existing.updatedAt !== docData.updatedAt);
        updatedCount += mergeDeltaDocsIntoCache('batches', bDocs, (existing, docData) => (
          existing.updatedAt !== docData.updatedAt ||
          existing.currentStage !== docData.currentStage ||
          existing.status !== docData.status ||
          existing.isArchived !== docData.isArchived ||
          existing.vendorId !== docData.vendorId ||
          existing.remainingQty !== docData.remainingQty ||
          existing.initialQty !== docData.initialQty ||
          existing.currentQty !== docData.currentQty ||
          existing.recheckCount !== docData.recheckCount ||
          existing.rackLocation !== docData.rackLocation
        ));

        for (let i = 0; i < extraTables.length; i++) {
          updatedCount += mergeDeltaDocsIntoCache(extraTables[i], results[3 + i], (existing, docData) => existing.updatedAt !== docData.updatedAt);
        }
      } catch (err) {
        console.warn('[DB] syncBatchesDeltaAsync warning:', err.message);
      } finally {
        _deltaSyncPromise = null;
      }
      return { updated: updatedCount };
    })();

    return _deltaSyncPromise;
  }

  function handleUserResumed() {
    _lastActiveTime = Date.now();
    if (db && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      pingCloud(4000).then(ok => {
        if (ok) {
          if (typeof recheckAllListeners === 'function' && !_firestoreSdkBroken) recheckAllListeners();
          syncBatchesDeltaAsync(true).catch(() => {});
        }
      }).catch(() => {});
    }
  }

  if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') handleUserResumed();
    });
    window.addEventListener('focus', handleUserResumed);
    ['click', 'keydown', 'touchstart'].forEach(evt => {
      window.addEventListener(evt, () => {
        _lastActiveTime = Date.now();
      }, { passive: true });
    });

    // Background Keep-Alive Heartbeat: Ping Firestore every 30 seconds (well within NAT 60s window)
    // Prevents router TCP timeouts and immediately self-heals any dropped cloud connection
    setInterval(() => {
      if (db && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        pingCloud(4000).catch(() => {});
      }
    }, 30 * 1000);
  }

  // In-memory cache for all collections
  const cache = {
    users: [],
    master: [],
    subcontractors: [],
    vendors: [],
    operators: [],
    inspectors: [],
    batches: [],
    stageRecords: [],
    lossTracker: [],
    rejectionTracker: [],
    recheckTracker: [],
    stockUploads: [],
    sales: [],
    productionRecords: [],
    monthlyPlans: [],
    productionSchedules: [],
    moulds: [],
    mouldMovements: [],
    mouldMaintenance: [],
    tasks: [],
    auditSessions: [],
    auditRecords: [],
    deliveryChallans: [],
    grnRecords: [],
    rawMaterials: [],
    printHistory: [],
    auditLogs: []
  };
  let localBackupData = {};
  let isLocalLoaded = false;
  let isCloudInitStarted = false;

  // High-performance $O(1)$ in-memory index maps
  const idIndex = {};
  for (const key of Object.keys(cache)) {
    idIndex[key] = new Map();
  }
  const batchesByNoIndex = new Map();
  const batchesByStageIndex = new Map();
  const activeWipBatches = [];
  const activeBatchesMap = new Map();
  const masterByJmrefIndex = new Map();
  const stageRecordsByBatchIndex = new Map();
  const stageRecordsByStageIndex = new Map();
  const lossTrackerByBatchIndex = new Map();
  const lossTrackerByStageIndex = new Map();
  let _memoStoreInventory = null;
  const _memoStoreInventoryById = new Map();
  const _memoStoreInventoryByJmref = new Map();

  function rebuildIndexesForTable(table) {
    const list = cache[table] || [];
    if (!idIndex[table]) idIndex[table] = new Map();
    const tableIdMap = idIndex[table];
    tableIdMap.clear();
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item && item.id) tableIdMap.set(item.id, item);
    }

    if (table === 'batches') {
      batchesByNoIndex.clear();
      batchesByStageIndex.clear();
      activeWipBatches.length = 0;
      activeBatchesMap.clear();
      const wipStageSet = new Set(['production','cryogenic','deflashing','waiting-trimming','trimming','post-curing','waiting-visual','visual','gauge','quality']);
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (!b) continue;
        const bNo = b.batchNo ? String(b.batchNo).trim() : '';
        const isRec = bNo && (bNo.includes('-REC-') || bNo.includes('REC'));
        if (bNo) {
          batchesByNoIndex.set(bNo, b);
          batchesByNoIndex.set(bNo.toUpperCase(), b);
          const firstPart = bNo.split(' ')[0];
          if (firstPart && !batchesByNoIndex.has(firstPart)) {
            batchesByNoIndex.set(firstPart, b);
          }
        }
        if (b.internalBatchNo != null) {
          batchesByNoIndex.set(String(b.internalBatchNo).trim(), b);
        }
        if (b.status === 'active' && !isRec && !b.isArchived && b.status !== 'missing') {
          activeBatchesMap.set(b.id, b);
          if (b.currentStage) {
            let stageList = batchesByStageIndex.get(b.currentStage);
            if (!stageList) {
              stageList = [];
              batchesByStageIndex.set(b.currentStage, stageList);
            }
            stageList.push(b);
            if (wipStageSet.has(b.currentStage)) {
              activeWipBatches.push(b);
            }
          }
        }
      }
    } else if (table === 'master') {
      masterByJmrefIndex.clear();
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || !m.jmrefNo) continue;
        const norm = String(m.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
        masterByJmrefIndex.set(norm, m);
        masterByJmrefIndex.set(String(m.jmrefNo).trim(), m);
      }
    } else if (table === 'stageRecords') {
      stageRecordsByBatchIndex.clear();
      stageRecordsByStageIndex.clear();
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        if (!r) continue;
        if (r.batchId) {
          let bList = stageRecordsByBatchIndex.get(r.batchId);
          if (!bList) {
            bList = [];
            stageRecordsByBatchIndex.set(r.batchId, bList);
          }
          bList.push(r);
        }
        if (r.stage) {
          let sList = stageRecordsByStageIndex.get(r.stage);
          if (!sList) {
            sList = [];
            stageRecordsByStageIndex.set(r.stage, sList);
          }
          sList.push(r);
        }
      }
    } else if (table === 'lossTracker') {
      lossTrackerByBatchIndex.clear();
      lossTrackerByStageIndex.clear();
      for (let i = 0; i < list.length; i++) {
        const l = list[i];
        if (!l) continue;
        if (l.batchId) {
          let bList = lossTrackerByBatchIndex.get(l.batchId);
          if (!bList) {
            bList = [];
            lossTrackerByBatchIndex.set(l.batchId, bList);
          }
          bList.push(l);
        }
        if (l.stage) {
          let sList = lossTrackerByStageIndex.get(l.stage);
          if (!sList) {
            sList = [];
            lossTrackerByStageIndex.set(l.stage, sList);
          }
          sList.push(l);
        }
      }
    }

    if (table === 'batches' || table === 'stageRecords' || table === 'master' || table === 'sales') {
      _memoStoreInventory = null;
      _memoStoreInventoryById.clear();
      _memoStoreInventoryByJmref.clear();
    }
  }

  function upsertBucketItem(bucketMap, key, id, row) {
    if (!key) return;
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = [];
      bucketMap.set(key, bucket);
    }
    const idx = bucket.findIndex(item => item && item.id === id);
    if (idx >= 0) bucket[idx] = row;
    else bucket.push(row);
  }

  function removeBucketItem(bucketMap, key, id) {
    if (!key) return;
    const bucket = bucketMap.get(key);
    if (!bucket || bucket.length === 0) return;
    const idx = bucket.findIndex(item => item && item.id === id);
    if (idx >= 0) bucket.splice(idx, 1);
  }

  function applyIncrementalIndexMutation(table, type, id, row, prevRow) {
    if (!idIndex[table]) {
      rebuildIndexesForTable(table);
      return;
    }
    const tableIdMap = idIndex[table];
    if (type === 'delete') {
      tableIdMap.delete(id);
    } else if (row && row.id) {
      tableIdMap.set(row.id, row);
    }

    if (table === 'batches') {
      const wipStageSet = new Set(['production','cryogenic','deflashing','waiting-trimming','trimming','post-curing','waiting-visual','visual','gauge','quality']);
      if (prevRow) {
        if (prevRow.currentStage) {
          removeBucketItem(batchesByStageIndex, prevRow.currentStage, id);
        }
        activeBatchesMap.delete(id);
        const wipIdx = activeWipBatches.findIndex(b => b && b.id === id);
        if (wipIdx >= 0) activeWipBatches.splice(wipIdx, 1);
        if (type === 'delete') {
          const oldNo = prevRow.batchNo ? String(prevRow.batchNo).trim() : '';
          if (oldNo) {
            if (batchesByNoIndex.get(oldNo) === prevRow) batchesByNoIndex.delete(oldNo);
            if (batchesByNoIndex.get(oldNo.toUpperCase()) === prevRow) batchesByNoIndex.delete(oldNo.toUpperCase());
            const firstPart = oldNo.split(' ')[0];
            if (firstPart && batchesByNoIndex.get(firstPart) === prevRow) batchesByNoIndex.delete(firstPart);
          }
          if (prevRow.internalBatchNo != null) {
            const oldIb = String(prevRow.internalBatchNo).trim();
            if (batchesByNoIndex.get(oldIb) === prevRow) batchesByNoIndex.delete(oldIb);
          }
        }
      }
      if (type !== 'delete' && row) {
        const bNo = row.batchNo ? String(row.batchNo).trim() : '';
        const isRec = bNo && (bNo.includes('-REC-') || bNo.includes('REC'));
        if (bNo) {
          batchesByNoIndex.set(bNo, row);
          batchesByNoIndex.set(bNo.toUpperCase(), row);
          const firstPart = bNo.split(' ')[0];
          if (firstPart && (!batchesByNoIndex.has(firstPart) || batchesByNoIndex.get(firstPart)?.id === id)) {
            batchesByNoIndex.set(firstPart, row);
          }
        }
        if (row.internalBatchNo != null) {
          batchesByNoIndex.set(String(row.internalBatchNo).trim(), row);
        }
        if (row.status === 'active' && !isRec && !row.isArchived && row.status !== 'missing') {
          activeBatchesMap.set(row.id, row);
          if (row.currentStage) {
            upsertBucketItem(batchesByStageIndex, row.currentStage, row.id, row);
            if (wipStageSet.has(row.currentStage)) {
              activeWipBatches.push(row);
            }
          }
        }
      }
    } else if (table === 'master') {
      if (type === 'delete') {
        rebuildIndexesForTable('master');
        return;
      }
      if (row && row.jmrefNo) {
        const norm = String(row.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
        masterByJmrefIndex.set(norm, row);
        masterByJmrefIndex.set(String(row.jmrefNo).trim(), row);
      }
    } else if (table === 'stageRecords') {
      if (prevRow) {
        if (prevRow.batchId && (type === 'delete' || !row || row.batchId !== prevRow.batchId)) {
          removeBucketItem(stageRecordsByBatchIndex, prevRow.batchId, id);
        }
        if (prevRow.stage && (type === 'delete' || !row || row.stage !== prevRow.stage)) {
          removeBucketItem(stageRecordsByStageIndex, prevRow.stage, id);
        }
      }
      if (type !== 'delete' && row) {
        if (row.batchId) upsertBucketItem(stageRecordsByBatchIndex, row.batchId, row.id, row);
        if (row.stage) upsertBucketItem(stageRecordsByStageIndex, row.stage, row.id, row);
      }
    } else if (table === 'lossTracker') {
      if (prevRow) {
        if (prevRow.batchId && (type === 'delete' || !row || row.batchId !== prevRow.batchId)) {
          removeBucketItem(lossTrackerByBatchIndex, prevRow.batchId, id);
        }
        if (prevRow.stage && (type === 'delete' || !row || row.stage !== prevRow.stage)) {
          removeBucketItem(lossTrackerByStageIndex, prevRow.stage, id);
        }
      }
      if (type !== 'delete' && row) {
        if (row.batchId) upsertBucketItem(lossTrackerByBatchIndex, row.batchId, row.id, row);
        if (row.stage) upsertBucketItem(lossTrackerByStageIndex, row.stage, row.id, row);
      }
    }

    if (table === 'batches' || table === 'stageRecords' || table === 'master' || table === 'sales') {
      _memoStoreInventory = null;
      _memoStoreInventoryById.clear();
      _memoStoreInventoryByJmref.clear();
    }
  }

  // Helper to load localStorage cache into memory on startup
  function loadLocalCache() {
    for (const key of Object.keys(cache)) {
      try {
        const data = localStorage.getItem(PREFIX + key);
        if (data) {
          let parsed = JSON.parse(data);
          if (Array.isArray(parsed)) {
            const filtered = parsed.filter(item => {
              if (!item) return false;
              if (key === 'batches') {
                const bNo = String(item.batchNo || '');
                if (bNo.includes('-REC-') || bNo.includes('REC')) return false;
              }
              return !isTestEntity(item, key);
            });
            if (filtered.length !== parsed.length) {
              parsed = filtered;
              localStorage.setItem(PREFIX + key, JSON.stringify(parsed));
            }
          }
          cache[key] = parsed;
          localBackupData[key] = parsed;
        } else {
          localBackupData[key] = [];
        }
      } catch (e) {
        console.error(`Error reading local cache for ${key}:`, e);
        localBackupData[key] = [];
      }
      rebuildIndexesForTable(key);
    }
    runRecheckPatch();
    runStoreSyncPatch();
  }

  // For massive historical collections, store only the recent sliding window in localStorage
  // to avoid hitting 5MB browser quota and blocking main thread with 8.5MB JSON stringify
  const STORAGE_LIMITS = {
    batches: 2500,
    stageRecords: 1500,
    lossTracker: 1000,
    recheckTracker: 1000,
    rejectionTracker: 1000,
    auditLogs: 500,
    printHistory: 500
  };

  function prepareForStorage(table, data, customLimit) {
    if (!Array.isArray(data)) return [];
    const limit = customLimit || STORAGE_LIMITS[table];
    if (!limit || data.length <= limit) return data;

    if (table === 'batches') {
      // Preserve ALL active/recheck/missing WIP batches and unarchived Store batches first, fill remainder with latest archived
      const priority = [];
      const secondary = [];
      for (let i = 0; i < data.length; i++) {
        const b = data[i];
        if (!b) continue;
        if (b.status === 'active' || b.status === 'recheck' || b.status === 'missing' || b.isArchived === false) {
          priority.push(b);
        } else {
          secondary.push(b);
        }
      }
      const remainingSlots = Math.max(0, limit - priority.length);
      return remainingSlots > 0 ? priority.concat(secondary.slice(-remainingSlots)) : priority;
    }

    return data.slice(-limit);
  }

  const EVICTION_ORDER = ['auditLogs', 'printHistory', 'lossTracker', 'recheckTracker', 'rejectionTracker', 'auditRecords', 'auditSessions', 'stageRecords'];

  function writeTableToLocalStorage(table) {
    const rawData = cache[table] || [];
    let toSave = prepareForStorage(table, rawData);
    try {
      localStorage.setItem(PREFIX + table, JSON.stringify(toSave));
      return;
    } catch (e) {
      // QuotaExceededError recovery: evict lower-priority historical caches first so critical tables (e.g. batches) never freeze stale
      for (const victim of EVICTION_ORDER) {
        if (victim === table) continue;
        try {
          if (localStorage.getItem(PREFIX + victim) !== null) {
            localStorage.removeItem(PREFIX + victim);
            localStorage.setItem(PREFIX + table, JSON.stringify(toSave));
            return;
          }
        } catch (retryErr) {}
      }
      // Last-resort shrink if single table still exceeds quota
      if (toSave.length > 500) {
        try {
          toSave = prepareForStorage(table, rawData, Math.max(500, Math.floor(toSave.length / 2)));
          localStorage.setItem(PREFIX + table, JSON.stringify(toSave));
          return;
        } catch (finalErr) {
          console.warn(`Could not save ${table} to local cache even after eviction:`, finalErr);
          return;
        }
      }
      console.warn(`Could not save ${table} to local cache:`, e);
    }
  }

  // Debounced storage saver to prevent UI freezes on low-spec hardware
  const _saveTimers = {};
  function saveLocal(table) {
    if (_saveTimers[table]) clearTimeout(_saveTimers[table]);
    _saveTimers[table] = setTimeout(() => {
      delete _saveTimers[table];
      writeTableToLocalStorage(table);
    }, 150);
  }

  function saveLocalImmediate(table) {
    if (_saveTimers[table]) {
      clearTimeout(_saveTimers[table]);
      delete _saveTimers[table];
    }
    writeTableToLocalStorage(table);
  }

  function flushPendingLocalSaves() {
    Object.keys(_saveTimers).forEach(table => {
      if (_saveTimers[table]) {
        clearTimeout(_saveTimers[table]);
        delete _saveTimers[table];
        writeTableToLocalStorage(table);
      }
    });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', flushPendingLocalSaves);
    window.addEventListener('beforeunload', flushPendingLocalSaves);
  }

  // Synchronously load cache and defaults instantly (< 5ms) without waiting for network/cloud
  function initLocal() {
    if (isLocalLoaded) return;
    loadLocalCache();
    seedDefaults();
    isLocalLoaded = true;
  }

  // Generate ID
  function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // Smart Master Data Caching with Cross-Device Cloud Sync
  async function syncMasterDataIfStale(force = false) {
    if (!db) return;
    const now = Date.now();
    const lastSync = Number(localStorage.getItem('jmpl_master_cache_time') || 0);
    const localCount = (cache.master || []).length;

    // Check if we can safely serve from local cache:
    // Only skip network if not forced, synced recently (under 4 hours), and we have the full catalogue (>= 303 items)
    if (!force && lastSync && (now - lastSync < 4 * 60 * 60 * 1000) && localCount >= 303) {
      console.log(`[DB] Master reference data served from local cache (${localCount} parts, 0 DB reads).`);
      return;
    }

    try {
      console.log(`[DB] Syncing master reference data from cloud Firestore (local: ${localCount} parts)...`);
      const masterTables = ['master', 'vendors', 'subcontractors', 'operators', 'inspectors', 'users', 'moulds'];
      const results = await Promise.all(masterTables.map(t => db.collection(t).get().catch(err => {
        console.warn(`[DB] Master fetch error on ${t}:`, err);
        return null;
      })));
      
      results.forEach((snap, idx) => {
        if (snap && snap.docs) {
          const t = masterTables[idx];
          cache[t] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable(t);
          saveLocal(t);
          triggerDataChange(t);
        }
      });
      const syncTimestamp = Date.now();
      localStorage.setItem('jmpl_master_cache_time', String(syncTimestamp));
      console.log(`[DB] Master reference data cached successfully (${(cache.master || []).length} parts).`);
    } catch(err) {
      console.warn("[DB] Master data sync warning:", err);
    }
  }

  function refreshMasterData() {
    localStorage.removeItem('jmpl_master_cache_time');
    return syncMasterDataIfStale(true);
  }

  // Broadcasts a lightweight master sync event to all connected machines (< 1KB)
  async function notifyMasterSync() {
    if (!db) return;
    try {
      const now = Date.now();
      localStorage.setItem('jmpl_master_cache_time', String(now));
      const user = (typeof Auth !== 'undefined' && Auth.getSession()) ? Auth.getSession().username : 'system';
      const parts = cache.master || [];
      const lastPart = parts.length > 0 ? (parts[parts.length - 1].partNo || parts[parts.length - 1].jmrefNo || '') : '';
      await db.collection('metadata').doc('master_sync').set({
        updatedAt: now,
        count: parts.length,
        lastPart: String(lastPart),
        updatedBy: user
      }, { merge: true });
      console.log(`[DB] Master sync notification published to cloud (${parts.length} parts).`);
    } catch(err) {
      console.warn("[DB] Failed to notify master sync:", err);
    }
  }

  // On-Demand Module Loader: Loads heavy and module-specific collections strictly when needed.
  const _loadedModules = new Set();
  async function ensureModuleLoaded(moduleId, force = false) {
    if (!db) return;
    if (force) _loadedModules.delete(moduleId);
    if (_loadedModules.has(moduleId)) return;

    try {
      if (moduleId === 'master') {
        _loadedModules.add(moduleId);
        const [mSnap, mouldsSnap] = await Promise.all([
          db.collection('master').get().catch(err => {
            console.warn("[DB] Master fetch error on ensureModuleLoaded:", err);
            return null;
          }),
          db.collection('moulds').get().catch(err => {
            console.warn("[DB] Moulds fetch error on ensureModuleLoaded:", err);
            return null;
          })
        ]);
        if (mSnap && mSnap.docs && mSnap.docs.length > 0) {
          cache.master = mSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('master');
          saveLocal('master');
          triggerDataChange('master');
        }
        if (mouldsSnap && mouldsSnap.docs && mouldsSnap.docs.length > 0) {
          cache.moulds = mouldsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('moulds');
          saveLocal('moulds');
          triggerDataChange('moulds');
        }
        localStorage.setItem('jmpl_master_cache_time', String(Date.now()));
      } else if (moduleId === 'mould-tracking') {
        _loadedModules.add(moduleId);
        const [mSnap, mmSnap, mmtSnap] = await Promise.all([
          db.collection('moulds').get().catch(() => null),
          db.collection('mouldMovements').get().catch(() => null),
          db.collection('mouldMaintenance').get().catch(() => null)
        ]);
        if (mSnap && mSnap.docs && mSnap.docs.length > 0) {
          cache.moulds = mSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('moulds');
          saveLocal('moulds');
        }
        if (mmSnap && mmSnap.docs && mmSnap.docs.length > 0) {
          cache.mouldMovements = mmSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('mouldMovements');
          saveLocal('mouldMovements');
        }
        if (mmtSnap && mmtSnap.docs && mmtSnap.docs.length > 0) {
          cache.mouldMaintenance = mmtSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('mouldMaintenance');
          saveLocal('mouldMaintenance');
        }
        triggerDataChange('moulds');
      } else if (moduleId === 'delivery-challan' || moduleId === 'dc-jobwork' || moduleId === 'dc-rm-processing') {
        _loadedModules.add('delivery-challan');
        _loadedModules.add('dc-jobwork');
        _loadedModules.add('dc-rm-processing');
        if (!_deliveryChallansListener && typeof db.collection === 'function') {
          _deliveryChallansListener = db.collection('deliveryChallans').onSnapshot(snap => {
            if (!snap || !snap.docs) return;
            cache.deliveryChallans = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            rebuildIndexesForTable('deliveryChallans');
            saveLocal('deliveryChallans');
            triggerDataChange('deliveryChallans');
          }, err => console.warn('[DB] deliveryChallans listener warning:', err));
        } else {
          const dcSnap = await db.collection('deliveryChallans').get().catch(err => { console.warn("[DB] deliveryChallans fetch error:", err); return null; });
          if (dcSnap && dcSnap.docs) {
            cache.deliveryChallans = dcSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            rebuildIndexesForTable('deliveryChallans');
            saveLocal('deliveryChallans');
            triggerDataChange('deliveryChallans');
          }
        }
        const [rmSnap, grnSnap] = await Promise.all([
          db.collection('rawMaterials').get().catch(err => { console.warn("[DB] rawMaterials fetch error:", err); return null; }),
          db.collection('grnRecords').get().catch(err => { console.warn("[DB] grnRecords fetch error:", err); return null; })
        ]);
        if (rmSnap && rmSnap.docs && rmSnap.docs.length > 0) {
          cache.rawMaterials = rmSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('rawMaterials');
          saveLocal('rawMaterials');
          triggerDataChange('rawMaterials');
        }
        if (grnSnap && grnSnap.docs && grnSnap.docs.length > 0) {
          cache.grnRecords = grnSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('grnRecords');
          saveLocal('grnRecords');
          triggerDataChange('grnRecords');
        }
      } else if (moduleId === 'raw-material' || moduleId === 'rm-master') {
        _loadedModules.add(moduleId);
        const [grnSnap, rmSnap] = await Promise.all([
          db.collection('grnRecords').get().catch(err => { console.warn("[DB] grnRecords fetch error:", err); return null; }),
          db.collection('rawMaterials').get().catch(err => { console.warn("[DB] rawMaterials fetch error:", err); return null; })
        ]);
        if (grnSnap && grnSnap.docs && grnSnap.docs.length > 0) {
          cache.grnRecords = grnSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('grnRecords');
          saveLocal('grnRecords');
          triggerDataChange('grnRecords');
        }
        if (rmSnap && rmSnap.docs && rmSnap.docs.length > 0) {
          cache.rawMaterials = rmSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('rawMaterials');
          saveLocal('rawMaterials');
          triggerDataChange('rawMaterials');
        }
      } else if (moduleId === 'monthly-plan') {
        _loadedModules.add(moduleId);
        const snap = await db.collection('monthlyPlans').get().catch(() => null);
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.monthlyPlans = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('monthlyPlans');
          saveLocal('monthlyPlans');
          triggerDataChange('monthlyPlans');
        }
      } else if (moduleId === 'prod-sched') {
        _loadedModules.add(moduleId);
        const snap = await db.collection('productionSchedules').get().catch(() => null);
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.productionSchedules = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('productionSchedules');
          saveLocal('productionSchedules');
          triggerDataChange('productionSchedules');
        }
      } else if (moduleId === 'task-tracking') {
        _loadedModules.add(moduleId);
        const snap = await db.collection('tasks').get().catch(() => null);
        if (snap && snap.docs) {
          cache.tasks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('tasks');
          saveLocal('tasks');
          triggerDataChange('tasks');
        }
      } else if (moduleId === 'stock-audit' || moduleId === 'report_stock_audit' || moduleId === 'report_audit_missing') {
        _loadedModules.add('stock-audit');
        if (!_auditSessionsListener && typeof db.collection === 'function') {
          _auditSessionsListener = db.collection('auditSessions').onSnapshot(snap => {
            if (!snap || !snap.docs) return;
            cache.auditSessions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            rebuildIndexesForTable('auditSessions');
            saveLocal('auditSessions');
            triggerDataChange('auditSessions');
          }, err => console.warn('[DB] auditSessions listener warning:', err));
        } else {
          const snap = await db.collection('auditSessions').get().catch(() => null);
          if (snap && snap.docs) {
            cache.auditSessions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            rebuildIndexesForTable('auditSessions');
            saveLocal('auditSessions');
            triggerDataChange('auditSessions');
          }
        }
        // Ensure all unarchived Store (completed) + active WIP + missing batches and their stageRecords are synced for accurate stock audit counts
        if (typeof Batches !== 'undefined') {
          const fetches = [];
          if (typeof Batches.fetchUnarchivedFromCloud === 'function') fetches.push(Batches.fetchUnarchivedFromCloud().catch(() => {}));
          if (typeof Batches.fetchMissingBatchesFromCloud === 'function') fetches.push(Batches.fetchMissingBatchesFromCloud().catch(() => {}));
          if (fetches.length > 0) await Promise.all(fetches);
        }
        if (typeof Batches !== 'undefined' && typeof Batches.fetchMissingStageRecordsForActive === 'function') {
          Batches.fetchMissingStageRecordsForActive().catch(() => {});
        }
      } else if (moduleId === 'stock') {
        _loadedModules.add(moduleId);
        const snap = await db.collection('stockUploads').get().catch(() => null);
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.stockUploads = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('stockUploads');
          saveLocal('stockUploads');
          triggerDataChange('stockUploads');
        }
      } else if (moduleId === 'print-batch') {
        _loadedModules.add(moduleId);
        const snap = await db.collection('printHistory').get().catch(() => null);
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.printHistory = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('printHistory');
          saveLocal('printHistory');
          triggerDataChange('printHistory');
        }
      } else if (moduleId === 'admin') {
        _loadedModules.add(moduleId);
        const snap = await db.collection('auditLogs').get().catch(() => null);
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.auditLogs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('auditLogs');
          saveLocal('auditLogs');
          triggerDataChange('auditLogs');
        }
      }
    } catch(e) {
      console.warn(`[DB] Error loading module ${moduleId}:`, e);
    }
  }

  // Initialize Firebase and setup sync listeners
  async function init() {
    initLocal();
    if (isCloudInitStarted) return;
    isCloudInitStarted = true;

    // If local backup mode is active, we run strictly in offline fallback mode using local backup cache
    if (localStorage.getItem('jmpl_db_is_local_backup') === 'true') {
      console.log("Running in LOCAL BACKUP database mode (Offline sandbox).");
      runMouldMigration();
      runInternalBatchMigration();
      runMouldMasterMigration();
      runUserDeduplicationMigration();
      runVisualMigration();
      isInitialized = true;
      return;
    }

    // 2. Check if Firebase is loaded via CDN script tags
    if (typeof firebase === 'undefined') {
      console.warn("Firebase SDK not loaded. Running in offline localStorage-only fallback mode.");
      runMouldMigration();
      runInternalBatchMigration();
      runMouldMasterMigration();
      runUserDeduplicationMigration();
      runVisualMigration();
      isInitialized = true;
      return;
    }

    // Proactively clear any legacy stalled Firestore IndexedDB to eliminate multi-tab deadlocks
    try {
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        indexedDB.databases().then(dbs => {
          (dbs || []).forEach(d => {
            if (d && d.name && d.name.includes('firestore')) {
              console.log("[DB] Clearing legacy Firestore IndexedDB to eliminate locks:", d.name);
              try { indexedDB.deleteDatabase(d.name); } catch(e) {}
            }
          });
        }).catch(() => {});
      }
    } catch (e) {}

    try {
      // Initialize Firebase App
      if (!firebase.apps.length) {
        firebase.initializeApp(JMPL_CONFIG.firebaseConfig);
      }
      
      const firestoreInstance = firebase.firestore();
      try {
        firestoreInstance.settings({ experimentalAutoDetectLongPolling: true });
      } catch (settingsErr) {
        console.warn("[DB] Firestore settings warning:", settingsErr);
      }

      // In-Memory Mode: JMPL uses localStorage for fast caching; running Firestore in-memory
      // guarantees zero IndexedDB transaction deadlocks, zero multi-tab conflicts, and instant startup.
      db = firestoreInstance;

      // 3. Set up listeners ONLY for core shopfloor operational tables with a lean sliding window.
      // Heavy tables and module-specific tables (auditRecords, challans, plans, logs) are loaded on-demand.
      // Master tables are cached with a 12-hour TTL and fetched once, saving thousands of reads per load.
      const CORE_REALTIME_TABLES = ['batches', 'stageRecords', 'lossTracker', 'productionRecords', 'sales', 'rejectionTracker', 'recheckTracker'];
      
      const now = new Date();
      const d30 = new Date(now);
      d30.setDate(d30.getDate() - 30);
      const cutoff30 = d30.toISOString().slice(0, 10);

      // Real-time Batch/Stage Movement Signal Listener: Watches 1 lightweight metadata doc (1 read per move).
      // Guarantees immediate catch-up across all browsers even if WebChannel batches snapshot lagged or PC clocks differ.
      let isInitialBatchSignal = true;
      try {
        db.collection('metadata').doc('batch_sync').onSnapshot(snap => {
          if (!snap.exists) { isInitialBatchSignal = false; return; }
          if (isInitialBatchSignal) { isInitialBatchSignal = false; return; }
          const data = snap.data() || {};
          const marks = data.batchMarks || {};
          const ids = Array.isArray(data.batchIds) ? data.batchIds : Object.keys(marks);
          if (!ids.length) return;

          const staleIds = ids.filter(bid => {
            if (!bid) return false;
            const signalUpdatedAt = marks[bid] || data.updatedAt || '';
            if (_recentLocalBatchSyncMarks.get(bid) === signalUpdatedAt) return false;
            const localBatch = (idIndex.batches && idIndex.batches.get(bid)) || findById('batches', bid);
            return !localBatch || (signalUpdatedAt && localBatch.updatedAt !== signalUpdatedAt);
          });
          if (staleIds.length === 0) return;

          if (_batchSyncFallbackTimer) clearTimeout(_batchSyncFallbackTimer);
          _batchSyncFallbackTimer = null;
          syncSpecificBatchesFromCloud(staleIds).catch(() => syncBatchesDeltaAsync(true).catch(() => {}));
        }, err => console.warn("[DB] Batch metadata sync listener warning:", err));
      } catch (e) {
        console.warn("[DB] Setup batch sync listener failed:", e);
      }

      // Real-time Master Reference Data Sync: Watches a single lightweight metadata doc (1 read).
      // Automatically refreshes parts catalogue when any other machine/admin modifies products.
      try {
        db.collection('metadata').doc('master_sync').onSnapshot(snap => {
          if (!snap.exists) return;
          const data = snap.data();
          const remoteTime = Number(data?.updatedAt || 0);
          const localTime = Number(localStorage.getItem('jmpl_master_cache_time') || 0);
          const localCount = (cache.master || []).length;
          const remoteCount = Number(data?.count || 0);

          if (remoteTime > localTime || (remoteCount > 0 && Math.abs(remoteCount - localCount) > 0)) {
            console.log(`[DB] Realtime master sync triggered from cloud (remote: ${remoteCount}, local: ${localCount}). Syncing...`);
            refreshMasterData().catch(console.warn);
          }
        }, err => console.warn("[DB] Master metadata sync listener warning:", err));
      } catch(e) {
        console.warn("[DB] Setup master sync listener failed:", e);
      }

      // Refresh master data if local cache is empty or older than TTL or missing recent parts
      syncMasterDataIfStale();

      const tableUnsubscribers = {};
      const tableRetryTimers = {};

      function setupTableListener(table, retryAttempt = 0) {
        if (!db) return;
        if (tableUnsubscribers[table]) {
          try { tableUnsubscribers[table](); } catch (e) {}
          delete tableUnsubscribers[table];
        }
        if (tableRetryTimers[table]) {
          clearTimeout(tableRetryTimers[table]);
          delete tableRetryTimers[table];
        }

        let query = db.collection(table);
        if (table === 'batches') {
          // Only listen in real-time to active batches (completed batches don't need real-time push)
          query = query.where('status', '==', 'active');
        } else if (table === 'stageRecords' || table === 'lossTracker' || table === 'productionRecords' || table === 'rejectionTracker' || table === 'recheckTracker') {
          // Listen in real-time to active manufacturing window (last 30 days)
          query = query.where('date', '>=', cutoff30);
        } else if (table === 'sales') {
          query = query.where('saleDate', '>=', cutoff30);
        }

        let isInitial = true;

        const unsubscribe = query.onSnapshot(snapshot => {
          _lastSnapshotAt[table] = Date.now();
          // Every snapshot arrival proves an active, live cloud connection
          if (!_connectionHealthy) {
            _connectionHealthy = true;
            _consecutiveFailures = 0;
            triggerSyncStateChange('connection', false);
          } else {
            _consecutiveFailures = 0;
          }

          if (isInitial) {
            isInitial = false;
            const list = [];
            snapshot.forEach(doc => {
              list.push({ id: doc.id, ...doc.data() });
            });

            if (CORE_REALTIME_TABLES.includes(table)) {
              // Merge queried window with existing local/cached data
              const newMap = new Map(list.map(d => [d.id, d]));
              const merged = [];
              const staleActiveBatchIds = [];
              (cache[table] || []).forEach(item => {
                if (newMap.has(item.id)) {
                  merged.push(newMap.get(item.id));
                  newMap.delete(item.id);
                } else {
                  if (table === 'batches' && item.status === 'active') {
                    // Batches queried with where('status', '==', 'active') represent the authoritative active set.
                    // If an item in local cache was previously 'active' but is absent from Firestore's active set,
                    // verify its true cloud state (completed in Store with isArchived=false vs sold/rejected/missing)
                    // instead of blindly marking isArchived=true.
                    if (item.missingMarkedAt || item.status === 'missing') {
                      item.status = 'missing';
                      item.isArchived = true;
                    } else {
                      const hasPending = typeof getPendingSyncQueue === 'function' && getPendingSyncQueue().some(q => q.table === 'batches' && q.id === item.id);
                      if (!hasPending) {
                        staleActiveBatchIds.push(item.id);
                      }
                    }
                  }
                  merged.push(item);
                }
              });
              newMap.forEach(item => merged.push(item));
              cache[table] = merged;
              if (table === 'batches' && staleActiveBatchIds.length > 0 && typeof syncSpecificBatchesFromCloud === 'function') {
                setTimeout(() => { syncSpecificBatchesFromCloud(staleActiveBatchIds).catch(() => {}); }, 200);
              }
            } else {
              cache[table] = list;
            }

            rebuildIndexesForTable(table);
            saveLocal(table);
            if (table === 'batches' || table === 'stageRecords') {
              recordMaxUpdatedAt(list);
            }
            if (['batches', 'recheckTracker', 'stageRecords', 'lossTracker'].includes(table)) {
              runRecheckPatch();
            }
            if (table === 'batches' || table === 'stageRecords') {
              reconcileActiveBatchStages();
            }
            triggerDataChange(table);
            return;
          }

          // Incremental Delta Updates using snapshot.docChanges()
          const changes = snapshot.docChanges();
          if (!changes || changes.length === 0) return;

          let modifiedAny = false;
          const currentTable = cache[table];
          const tableIdMap = idIndex[table];

          changes.forEach(change => {
            const docId = change.doc.id;
            const docData = { id: docId, ...change.doc.data() };

            if (change.type === 'added' || change.type === 'modified') {
              const existing = tableIdMap ? tableIdMap.get(docId) : null;
              if (existing) {
                const sameUpdatedAt = Boolean(existing.updatedAt && docData.updatedAt && existing.updatedAt === docData.updatedAt);
                const sameBatchCore = table !== 'batches' || (
                  existing.currentStage === docData.currentStage &&
                  existing.status === docData.status &&
                  existing.isArchived === docData.isArchived &&
                  existing.remainingQty === docData.remainingQty &&
                  existing.vendorId === docData.vendorId
                );
                Object.assign(existing, docData);
                if (!(sameUpdatedAt && sameBatchCore)) {
                  modifiedAny = true;
                }
              } else {
                currentTable.push(docData);
                modifiedAny = true;
              }
            } else if (change.type === 'removed') {
              if (table === 'batches' && docData.status && docData.status !== 'active') {
                // When an active batch transitions to completed/rejected, it leaves the status=='active' query.
                // We keep it in cache and update its status rather than deleting it.
                if (tableIdMap && tableIdMap.has(docId)) {
                  const existing = tableIdMap.get(docId);
                  Object.assign(existing, docData);
                }
              } else {
                const idx = currentTable.findIndex(d => d.id === docId);
                if (idx !== -1) {
                  currentTable.splice(idx, 1);
                }
              }
              modifiedAny = true;
            }
          });

          if (modifiedAny) {
            rebuildIndexesForTable(table);
            saveLocal(table);
            if (table === 'batches' || table === 'stageRecords') {
              recordMaxUpdatedAt(changes.map(c => c.doc && c.doc.data()).filter(Boolean));
            }
            if (['batches', 'recheckTracker', 'stageRecords', 'lossTracker'].includes(table)) {
              runRecheckPatch();
            }
            if (table === 'batches' || table === 'stageRecords') {
              reconcileActiveBatchStages();
            }
            triggerDataChange(table);
          }
        }, err => {
          console.warn(`Firestore listener notice on table "${table}":`, err.message);
          delete tableUnsubscribers[table];

          // Auto-resubscribe after delay so this table listener is never lost forever
          const backoff = Math.min(30000, 2000 * Math.pow(1.5, Math.min(retryAttempt, 5)));
          tableRetryTimers[table] = setTimeout(() => {
            if (db && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
              setupTableListener(table, retryAttempt + 1);
            }
          }, backoff);

          // Only flag connection unhealthy if navigator is explicitly offline
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            _connectionHealthy = false;
            triggerSyncStateChange('connection', true);
          }
        });

        tableUnsubscribers[table] = unsubscribe;
      }

      recheckAllListeners = function() {
        if (!db) return;
        CORE_REALTIME_TABLES.forEach(t => {
          if (!tableUnsubscribers[t]) {
            setupTableListener(t, 0);
          }
        });
      };

      CORE_REALTIME_TABLES.forEach(table => setupTableListener(table, 0));
      // Immediately fetch latest cloud deltas in parallel instead of waiting for WebChannel initial onSnapshot handshake
      syncBatchesDeltaAsync(true).catch(() => {});
      if (typeof Batches !== 'undefined' && typeof Batches.fetchMissingBatchesFromCloud === 'function') {
        Batches.fetchMissingBatchesFromCloud();
      }
      if (typeof Batches !== 'undefined' && typeof Batches.fetchRejectedBatchesFromCloud === 'function') {
        Batches.fetchRejectedBatchesFromCloud();
      }

      if (typeof window !== 'undefined') {
        window.addEventListener('online', () => {
          processPendingSyncQueue();
        });
        setInterval(processPendingSyncQueue, 15000);
        setTimeout(processPendingSyncQueue, 2000);
      }

      isCloudSyncComplete = true;
      _connectionHealthy = true;
      _consecutiveFailures = 0;
      triggerSyncStateChange('connection', false);
      localStorage.setItem('jmpl_archival_migration_run_v1', 'true');
      runRecheckPatch();
    } catch (e) {
      console.error("Failed to initialize Firebase database:", e);
    }

    isInitialized = true;
    _connectionHealthy = true;
    _consecutiveFailures = 0;
    triggerSyncStateChange('connection', false);
    runRecheckPatch();
  }

  // Migration assistant: checks if Firestore contains no batches/master parts but localStorage does
  async function checkAndMigrate() {
    if (!db) return;

    const isCloudEmpty = cache.master.length === 0 && cache.batches.length === 0;
    let hasLocalData = false;

    try {
      const localMaster = localBackupData.master || [];
      const localBatches = localBackupData.batches || [];
      if (localMaster.length > 0 || localBatches.length > 0) {
        hasLocalData = true;
      }
    } catch (e) {}

    if (isCloudEmpty && hasLocalData) {
      const runMigration = confirm(
        "JMPL CLOUD DETECTED:\n\nYour local browser contains tracking data, but the cloud Firestore database is currently empty.\n\nWould you like to import all your local inventory and batch records to the cloud database?"
      );

      if (runMigration) {
        if (typeof showToast === 'function') showToast("Starting cloud migration...", "info");
        try {
          const collections = Object.keys(cache);
          for (const table of collections) {
            const localData = localBackupData[table] || [];
            if (localData.length > 0) {
              console.log(`Migrating table "${table}" (${localData.length} records)...`);
              const batch = db.batch();
              localData.forEach(item => {
                const docRef = db.collection(table).doc(item.id || genId());
                const docData = { ...item };
                delete docData.id; // Store key as docId, remove id attribute inside document
                batch.set(docRef, docData);
              });
              await batch.commit();
            }
          }
          if (typeof showToast === 'function') showToast("Cloud migration complete!", "success");
        } catch (err) {
          console.error("Cloud migration failed:", err);
          if (typeof showToast === 'function') showToast("Cloud migration failed: " + err.message, "error");
        }
      }
    }
  }

  function runVisualMigration() {
    let migratedBatchesCount = 0;
    let migratedRecordsCount = 0;

    cache.batches.forEach(b => {
      if (b.currentStage === 'visual' && b.status === 'active' && (!b.createdAt || b.createdAt < '2026-07-25T00:00:00Z')) {
        b.currentStage = 'waiting-visual';
        b.updatedAt = new Date().toISOString();
        migratedBatchesCount++;

        // Update in Firestore
        if (db) {
          const docData = { ...b };
          delete docData.id;
          db.collection('batches').doc(b.id).set(docData).catch(err => {
            console.error(`Migration set error on batch ${b.id}:`, err);
          });
        }

        // Find last stage record for this batch where movedTo was 'visual'
        const records = cache.stageRecords.filter(r => r.batchId === b.id && r.movedTo === 'visual');
        if (records.length > 0) {
          records.sort((a, b) => (a.createdAt || a.date || '').localeCompare(b.createdAt || b.date || ''));
          const lastRec = records[records.length - 1];
          lastRec.movedTo = 'waiting-visual';
          lastRec.updatedAt = new Date().toISOString();
          migratedRecordsCount++;

          if (db) {
            const docData = { ...lastRec };
            delete docData.id;
            db.collection('stageRecords').doc(lastRec.id).set(docData).catch(err => {
              console.error(`Migration set error on stageRecord ${lastRec.id}:`, err);
            });
          }
        }
      }
    });

    if (migratedBatchesCount > 0) {
      localStorage.setItem(PREFIX + 'batches', JSON.stringify(cache.batches));
      if (migratedRecordsCount > 0) {
        localStorage.setItem(PREFIX + 'stageRecords', JSON.stringify(cache.stageRecords));
      }
      console.log(`[Migration] Successfully moved ${migratedBatchesCount} batches and ${migratedRecordsCount} stage records to "waiting-visual".`);
    }
  }

  function runRecheckPatch() {
    const TARGET = '7033-JSV/258/170926-11-D-S-1';
    const batches = (cache.batches || []).filter(b => b && b.batchNo && b.batchNo.trim() === TARGET.trim());
    if (batches.length === 0) return;

    batches.forEach(b => {
      let bChanged = false;
      if (b.recheckIteration !== 1 || b.recheckCount !== 1) {
        b.recheckIteration = 1;
        b.recheckCount = 1;
        b.updatedAt = new Date().toISOString();
        bChanged = true;
      }
      if (bChanged) {
        saveLocal('batches');
        if (db) {
          const docData = { ...b };
          delete docData.id;
          db.collection('batches').doc(b.id).set(docData, { merge: true }).catch(err => {
            console.error('Error updating batch recheck:', err);
          });
        }
      }

      // 1. Recheck tracker records
      const rts = (cache.recheckTracker || []).filter(r => r && (r.batchId === b.id || (r.batchNo && r.batchNo.trim() === TARGET.trim())));
      if (rts.length > 1) {
        rts.sort((x, y) => (x.createdAt || x.date || '').localeCompare(y.createdAt || y.date || ''));
        const toRemove = rts.slice(0, rts.length - 1);
        const toKeep = rts[rts.length - 1];
        toKeep.recheckNo = 1;
        toKeep.updatedAt = new Date().toISOString();

        toRemove.forEach(rem => {
          const idx = cache.recheckTracker.findIndex(x => x.id === rem.id);
          if (idx !== -1) cache.recheckTracker.splice(idx, 1);
          if (db) {
            db.collection('recheckTracker').doc(rem.id).delete().catch(console.error);
          }
        });
        if (db) {
          const docData = { ...toKeep };
          delete docData.id;
          db.collection('recheckTracker').doc(toKeep.id).set(docData, { merge: true }).catch(console.error);
        }
        saveLocal('recheckTracker');
      } else if (rts.length === 1) {
        if (rts[0].recheckNo !== 1) {
          rts[0].recheckNo = 1;
          rts[0].updatedAt = new Date().toISOString();
          if (db) {
            const docData = { ...rts[0] };
            delete docData.id;
            db.collection('recheckTracker').doc(rts[0].id).set(docData, { merge: true }).catch(console.error);
          }
          saveLocal('recheckTracker');
        }
      }

      // 2. Stage records
      const srs = (cache.stageRecords || []).filter(r => r && (r.batchId === b.id || (r.batchNo && r.batchNo.trim() === TARGET.trim())));
      let srChanged = false;
      srs.forEach(r => {
        let changed = false;
        if (r.recheckNo && r.recheckNo !== 1) {
          r.recheckNo = 1;
          changed = true;
        }
        if (r.iterationNo && r.iterationNo !== 1) {
          r.iterationNo = 1;
          changed = true;
        }
        if (changed) {
          r.updatedAt = new Date().toISOString();
          srChanged = true;
          if (db) {
            const docData = { ...r };
            delete docData.id;
            db.collection('stageRecords').doc(r.id).set(docData, { merge: true }).catch(console.error);
          }
        }
      });
      if (srChanged) saveLocal('stageRecords');

      // 3. Loss tracker
      const lts = (cache.lossTracker || []).filter(r => r && r.batchId === b.id);
      let ltChanged = false;
      lts.forEach(r => {
        if (r.iterationNo && r.iterationNo !== 1) {
          r.iterationNo = 1;
          r.updatedAt = new Date().toISOString();
          ltChanged = true;
          if (db) {
            const docData = { ...r };
            delete docData.id;
            db.collection('lossTracker').doc(r.id).set(docData, { merge: true }).catch(console.error);
          }
        }
      });
      if (ltChanged) saveLocal('lossTracker');
    });

    if (db && !runRecheckPatch._cloudChecked) {
      runRecheckPatch._cloudChecked = true;
      db.collection('batches').where('batchNo', '==', TARGET).get().then(snap => {
        snap.forEach(doc => {
          const data = doc.data();
          if (data.recheckIteration !== 1 || data.recheckCount !== 1) {
            doc.ref.update({ recheckIteration: 1, recheckCount: 1, updatedAt: new Date().toISOString() }).catch(console.error);
          }
        });
      }).catch(err => console.warn('Cloud batch query notice:', err.message));
    }
  }

  function runStoreSyncPatch() {
    const TARGET = '7091-030826-24-D-S-1-REP';
    const batches = (cache.batches || []).filter(b => b && b.batchNo && b.batchNo.trim() === TARGET.trim());
    let changed = false;
    batches.forEach(b => {
      if (b.currentStage !== 'store' || b.status !== 'completed') {
        b.currentStage = 'store';
        b.status = 'completed';
        b.completedAt = b.completedAt || '2026-09-16T12:40:10.101Z';
        b.remainingQty = b.remainingQty || 6100;
        b.updatedAt = new Date().toISOString();
        changed = true;
        if (db) {
          db.collection('batches').doc(b.id).set({
            currentStage: 'store',
            status: 'completed',
            completedAt: b.completedAt,
            remainingQty: b.remainingQty,
            updatedAt: b.updatedAt
          }, { merge: true }).catch(console.error);
        }
      }
    });
    if (changed) {
      rebuildIndexesForTable('batches');
      saveLocal('batches');
    }
  }

  const _reconciledStageKeys = new Set();
  function reconcileActiveBatchStages() {
    // Diagnostic-only check on startup: never auto-write batches.currentStage to Cloud Firestore
    // from potentially partial local/windowed stageRecords caches. Admin can repair flagged mismatches explicitly.
    if (!cache.batches || !cache.batches.length || !cache.stageRecords || !cache.stageRecords.length) return;
    const mismatches = Batches.findStageMismatches();
    if (!mismatches.length) return;
    mismatches.forEach(({ batch: b, expectedStage }) => {
      const key = `${b.id}::${b.currentStage}->${expectedStage}`;
      if (_reconciledStageKeys.has(key)) return;
      _reconciledStageKeys.add(key);
      console.warn(`[DB Stage Check] Stage mismatch detected for ${b.batchNo}: current="${b.currentStage}", latestStageRecord="${expectedStage}". Use Admin Stage Diagnostics to reconcile.`);
    });
  }

  function runMouldMigration() {
    let migratedCount = 0;
    cache.master.forEach(p => {
      if (!p.moulds || p.moulds.length === 0) {
        p.moulds = [{
          mouldNo: 1,
          mouldType: 'Yet to be assigned',
          processFlow: 'Cryogenic',
          firstProcess: 'Cryogenic'
        }];
        p.updatedAt = new Date().toISOString();
        migratedCount++;
        // Update in Firestore
        if (db) {
          const docData = { ...p };
          delete docData.id;
          db.collection('master').doc(p.id).set(docData).catch(err => {
            console.error(`Migration set error on master part ${p.id}:`, err);
          });
        }
      }
    });
    if (migratedCount > 0) {
      localStorage.setItem(PREFIX + 'master', JSON.stringify(cache.master));
      console.log(`[Migration] Initialised default moulds for ${migratedCount} master parts.`);
    }
  }

  function runInternalBatchMigration() {
    let migratedCount = 0;
    // Sort batches chronologically by createdAt to assign correct sequential IDs
    const sortedBatches = [...cache.batches].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    let currentIdx = 1;
    
    sortedBatches.forEach(b => {
      const match = cache.batches.find(x => x.id === b.id);
      if (match) {
        if (match.internalBatchNo == null) {
          match.internalBatchNo = currentIdx;
          match.updatedAt = new Date().toISOString();
          migratedCount++;
          if (db) {
            const docData = { ...match };
            delete docData.id;
            db.collection('batches').doc(match.id).set(docData).catch(err => {
              console.error(`Migration error on batch ${match.id}:`, err);
            });
          }
        }
        currentIdx = match.internalBatchNo + 1;
      }
    });

    if (migratedCount > 0) {
      localStorage.setItem(PREFIX + 'batches', JSON.stringify(cache.batches));
      console.log(`[Migration] Migrated ${migratedCount} batches to have sequential internalBatchNo.`);
    }
  }

  function runMouldMasterMigration() {
    let migratedCount = 0;
    cache.master.forEach(p => {
      const mouldsList = p.moulds && p.moulds.length > 0 ? p.moulds : [{
        mouldNo: 1,
        mouldType: 'Yet to be assigned'
      }];
      
      mouldsList.forEach(mConfig => {
        const mouldNo = Number(mConfig.mouldNo) || 1;
        const mouldType = mConfig.mouldType || 'Yet to be assigned';
        const mouldId = `${p.jmrefNo}-${mouldType.toUpperCase().replace(/ /g, '_')}-${String(mouldNo).padStart(2, '0')}`;
        
        const exists = cache.moulds.some(m => m.mouldId === mouldId);
        if (!exists) {
          const newMould = {
            id: genId(),
            jmrefNo: p.jmrefNo,
            mouldNo: mouldNo,
            mouldType: mouldType,
            mouldId: mouldId,
            cavity: 0,
            size: '300*300',
            make: 'JMPL',
            client: 'JMPL',
            creationDate: new Date().toISOString().slice(0, 10),
            layoutDiagram: '',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          cache.moulds.push(newMould);
          migratedCount++;
          
          if (db) {
            const docData = { ...newMould };
            delete docData.id;
            db.collection('moulds').doc(newMould.id).set(docData).catch(err => {
              console.error(`Migration error on mould ${newMould.id}:`, err);
            });
          }
        }
      });
    });
    
    if (migratedCount > 0) {
      localStorage.setItem(PREFIX + 'moulds', JSON.stringify(cache.moulds));
      console.log(`[Migration] Seeded ${migratedCount} default mould master records.`);
    }
  }

  async function runArchivalMigration() {
    if (localStorage.getItem('jmpl_archival_migration_run_v1') === 'true') return;
    console.log("Running one-time archival migration to split active and completed/rejected batches...");
    
    let allBatches = [];
    let allSales = [];
    let allStageRecords = [];

    if (db) {
      try {
        const snapshot = await db.collection('batches').get();
        snapshot.forEach(doc => {
          allBatches.push({ id: doc.id, ...doc.data() });
        });
        
        const salesSnapshot = await db.collection('sales').get();
        salesSnapshot.forEach(doc => {
          allSales.push({ id: doc.id, ...doc.data() });
        });
        
        const stageRecordsSnapshot = await db.collection('stageRecords').get();
        stageRecordsSnapshot.forEach(doc => {
          allStageRecords.push({ id: doc.id, ...doc.data() });
        });
      } catch (err) {
        console.error("Migration failed to fetch cloud data:", err);
        return;
      }
    } else {
      allBatches = [...cache.batches];
      allSales = [...cache.sales];
      allStageRecords = [...cache.stageRecords];
    }
    
    // Group sales by jmref
    const salesByJmref = {};
    allSales.forEach(s => {
      if (s.jmrefNo) {
        salesByJmref[s.jmrefNo] = (salesByJmref[s.jmrefNo] || 0) + (Number(s.qty) || 0);
      }
    });
    
    // Map stageRecords inputQty of 'store' stage by batchId
    const storeQtyByBatchId = {};
    allStageRecords.forEach(r => {
      if (r.stage === 'store') {
        storeQtyByBatchId[r.batchId] = Number(r.inputQty) || 0;
      }
    });

    if (db) {
      let batch = db.batch();
      let writeCount = 0;
      
      for (const b of allBatches) {
        let isArchived = false;
        let remainingQty = Number(b.initialQty) || 0;
        
        if (b.status === 'completed') {
          const storeQty = storeQtyByBatchId[b.id] || Number(b.initialQty) || 0;
          const totalDeducted = salesByJmref[b.jmrefNo] || 0;
          
          // Match matching completed batches chronologically
          const jmrefCompleted = allBatches
            .filter(x => x.jmrefNo === b.jmrefNo && x.status === 'completed')
            .sort((a, b) => (a.completedAt || a.createdAt || '').localeCompare(b.completedAt || b.createdAt || ''));
            
          let tempDeducted = totalDeducted;
          let finalRemaining = storeQty;
          
          for (const jb of jmrefCompleted) {
            const jbStoreQty = storeQtyByBatchId[jb.id] || Number(jb.initialQty) || 0;
            const deduct = Math.min(jbStoreQty, tempDeducted);
            tempDeducted -= deduct;
            if (jb.id === b.id) {
              finalRemaining = jbStoreQty - deduct;
              break;
            }
          }
          
          remainingQty = finalRemaining;
          isArchived = remainingQty === 0;
        } else if (b.status === 'rejected') {
          isArchived = true;
          remainingQty = 0;
        } else {
          isArchived = false;
          remainingQty = Number(b.initialQty) || 0;
        }
        
        const docRef = db.collection('batches').doc(b.id);
        batch.update(docRef, {
          isArchived: isArchived,
          remainingQty: remainingQty
        });
        writeCount++;
        
        if (writeCount >= 400) {
          await batch.commit();
          batch = db.batch();
          writeCount = 0;
        }
      }
      
      if (writeCount > 0) {
        await batch.commit();
      }
    } else {
      // Local localStorage fallback
      cache.batches.forEach(b => {
        let isArchived = false;
        let remainingQty = Number(b.initialQty) || 0;
        
        if (b.status === 'completed') {
          const storeQty = storeQtyByBatchId[b.id] || Number(b.initialQty) || 0;
          const totalDeducted = salesByJmref[b.jmrefNo] || 0;
          
          const jmrefCompleted = allBatches
            .filter(x => x.jmrefNo === b.jmrefNo && x.status === 'completed')
            .sort((a, b) => (a.completedAt || a.createdAt || '').localeCompare(b.completedAt || b.createdAt || ''));
            
          let tempDeducted = totalDeducted;
          let finalRemaining = storeQty;
          
          for (const jb of jmrefCompleted) {
            const jbStoreQty = storeQtyByBatchId[jb.id] || Number(jb.initialQty) || 0;
            const deduct = Math.min(jbStoreQty, tempDeducted);
            tempDeducted -= deduct;
            if (jb.id === b.id) {
              finalRemaining = jbStoreQty - deduct;
              break;
            }
          }
          
          remainingQty = finalRemaining;
          isArchived = remainingQty === 0;
        } else if (b.status === 'rejected') {
          isArchived = true;
          remainingQty = 0;
        } else {
          isArchived = false;
          remainingQty = Number(b.initialQty) || 0;
        }
        
        b.isArchived = isArchived;
        b.remainingQty = remainingQty;
      });
      localStorage.setItem(PREFIX + 'batches', JSON.stringify(cache.batches));
    }
    
    localStorage.setItem('jmpl_archival_migration_run_v1', 'true');
    console.log("Archival migration completed successfully!");
  }

  function runUserDeduplicationMigration() {
    const users = getAll('users');
    const adminUsers = users.filter(u => u.username === 'admin');
    
    if (adminUsers.length > 1) {
      console.log(`[Migration] Found ${adminUsers.length} admin accounts. Consolidating into a single account.`);
      
      let primaryAdmin = adminUsers.find(u => u.username === 'admin');
      if (!primaryAdmin) {
        primaryAdmin = adminUsers[0];
        primaryAdmin.username = 'admin';
      }
      
      primaryAdmin.name = 'Administrator';
      primaryAdmin.password = primaryAdmin.password || '0ef400d2c3db25692c34e8b7f53a62a91919686099ed5b4d3daf6c72eda461ab';
      primaryAdmin.role = 'admin';
      primaryAdmin.permissions = ['admin','master','production','cryogenic','deflashing','trimming','post-curing','waiting-visual','visual','gauge','quality','store','stock','report_inventory','report_sales','report_production','report_cryogenic','report_deflashing','report_trimming','report_post_curing','report_waiting_visual','report_visual','report_gauge','report_rejected','report_recheck'];
      primaryAdmin.active = true;

      const duplicateIds = adminUsers.filter(u => u.id !== primaryAdmin.id).map(u => u.id);
      
      cache.users = cache.users.filter(u => !duplicateIds.includes(u.id));
      
      localStorage.setItem(PREFIX + 'users', JSON.stringify(cache.users));
      
      if (db) {
        const primaryData = { ...primaryAdmin };
        delete primaryData.id;
        db.collection('users').doc(primaryAdmin.id).set(primaryData).catch(err => {
          console.error(`Migration error saving primary admin:`, err);
        });

        duplicateIds.forEach(id => {
          db.collection('users').doc(id).delete().catch(err => {
            console.error(`Migration error deleting duplicate admin ${id}:`, err);
          });
        });
      }
      console.log(`[Migration] Consolidated admin accounts. Remaining admin account ID: ${primaryAdmin.id}`);
    }
  }

  // ── Core CRUD helper implementations ───────────────────────
  function getAll(table) {
    return cache[table] || [];
  }

  function setAll(table, data) {
    const cleanData = Array.isArray(data) ? data.filter(item => !isTestEntity(item, table)) : data;
    cache[table] = cleanData;
    rebuildIndexesForTable(table);
    saveLocal(table);
    if (db) {
      // Overwrite collection docs in Firestore
      const batch = db.batch();
      cleanData.forEach(item => {
        const docRef = db.collection(table).doc(item.id || genId());
        const docData = { ...item };
        delete docData.id;
        batch.set(docRef, docData);
      });
      batch.commit().catch(err => console.error(`Firebase setAll batch error on ${table}:`, err));
    }
  }

  function sanitizeFirestoreDoc(obj) {
    if (!obj || typeof obj !== 'object') {
      if (typeof obj === 'number' && !Number.isFinite(obj)) return null;
      return obj;
    }
    if (Array.isArray(obj)) {
      return obj.map(item => sanitizeFirestoreDoc(item));
    }
    const clean = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val === undefined) {
        clean[key] = null;
      } else if (typeof val === 'number' && !Number.isFinite(val)) {
        clean[key] = null;
      } else if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
        clean[key] = sanitizeFirestoreDoc(val);
      } else {
        clean[key] = val;
      }
    }
    return clean;
  }

  // Persistent Offline/Pending Sync Queue for Non-Destructive Mutations
  const PENDING_SYNC_KEY = 'jmpl_pending_sync_queue';
  function getPendingSyncQueue() {
    try {
      const q = localStorage.getItem(PENDING_SYNC_KEY);
      return q ? JSON.parse(q) : [];
    } catch (e) {
      return [];
    }
  }
  function savePendingSyncQueue(queue) {
    try {
      localStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(queue));
    } catch (e) {}
  }
  function enqueuePendingSync(table, id, operation = 'set', docData = null) {
    enqueuePendingSyncMany([{ table, id, operation, docData }]);
  }
  function enqueuePendingSyncMany(items) {
    if (!items || !items.length) return;
    const queue = getPendingSyncQueue();
    const nowTs = Date.now();
    for (const entry of items) {
      const existingIdx = queue.findIndex(item => item.table === entry.table && item.id === entry.id);
      const item = { table: entry.table, id: entry.id, operation: entry.operation || 'set', docData: entry.docData || null, timestamp: nowTs };
      if (existingIdx !== -1) {
        queue[existingIdx] = item;
      } else {
        queue.push(item);
      }
    }
    savePendingSyncQueue(queue);
  }
  function dequeuePendingSync(table, id) {
    dequeuePendingSyncMany([{ table, id }]);
  }
  function dequeuePendingSyncMany(items) {
    if (!items || !items.length) return;
    const queue = getPendingSyncQueue();
    if (!queue.length) return;
    const removeKeys = new Set(items.map(i => `${i.table}|${i.id}`));
    const filtered = queue.filter(item => !removeKeys.has(`${item.table}|${item.id}`));
    if (filtered.length !== queue.length) {
      savePendingSyncQueue(filtered);
    }
  }

  let _isProcessingSyncQueue = false;
  async function processPendingSyncQueue() {
    if (!db || _isProcessingSyncQueue) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const rawQueue = getPendingSyncQueue();
    if (!rawQueue.length) return;

    // Discard stale offline batch/stageRecord queue items (>5 min old) so delayed queues cannot overwrite newer moves
    const cutoffMs = Date.now() - 5 * 60 * 1000;
    const queue = rawQueue.filter(item => {
      if ((item.table === 'batches' || item.table === 'stageRecords') && item.timestamp && item.timestamp < cutoffMs) {
        return false;
      }
      return true;
    });
    if (queue.length !== rawQueue.length) {
      savePendingSyncQueue(queue);
    }
    if (!queue.length) return;

    _isProcessingSyncQueue = true;
    try {
      const remaining = [];
      for (let i = 0; i < queue.length; i += 400) {
        const chunk = queue.slice(i, i + 400);
        try {
          const batch = db.batch();
          let queuedOpsCount = 0;
          for (const item of chunk) {
            const ref = db.collection(item.table).doc(item.id);
            if (item.operation === 'delete') {
              batch.delete(ref);
              queuedOpsCount++;
            } else {
              let payload = item.docData;
              if (!payload && cache[item.table]) {
                const latest = cache[item.table].find(r => r && r.id === item.id);
                if (latest) {
                  payload = sanitizeFirestoreDoc({ ...latest });
                  delete payload.id;
                }
              }
              if (item.table === 'batches' && payload) {
                try {
                  const snap = await ref.get({ source: 'server' });
                  if (snap.exists) {
                    const remoteData = snap.data() || {};
                    if (remoteData.updatedAt && payload.updatedAt && remoteData.updatedAt > payload.updatedAt) {
                      applyRemoteDocToCache('batches', item.id, { id: snap.id, ...remoteData });
                      rebuildIndexesForTable('batches');
                      saveLocal('batches');
                      triggerDataChange('batches');
                      continue;
                    }
                  }
                } catch (_) {}
              }
              if (payload) {
                batch.set(ref, payload, { merge: true });
                queuedOpsCount++;
              }
            }
          }
          if (queuedOpsCount > 0) {
            await batch.commit();
            console.log(`[DB Queue] Batch synchronized ${queuedOpsCount} queued items.`);
          }
        } catch (batchErr) {
          console.warn(`[DB Queue] Batch commit fallback to item-by-item:`, batchErr.message);
          for (const item of chunk) {
            try {
              if (item.operation === 'delete') {
                await db.collection(item.table).doc(item.id).delete();
              } else {
                let payload = item.docData;
                if (!payload && cache[item.table]) {
                  const latest = cache[item.table].find(r => r && r.id === item.id);
                  if (latest) {
                    payload = sanitizeFirestoreDoc({ ...latest });
                    delete payload.id;
                  }
                }
                if (payload) {
                  await db.collection(item.table).doc(item.id).set(payload, { merge: true });
                }
              }
              console.log(`[DB Queue] Successfully synchronized item: ${item.table}/${item.id}`);
            } catch (err) {
              console.warn(`[DB Queue] Retry pending for ${item.table}/${item.id}:`, err.message);
              remaining.push(item);
            }
          }
        }
      }
      savePendingSyncQueue(remaining);
    } finally {
      _isProcessingSyncQueue = false;
    }
  }

  let _streamResetPromise = null;
  let _firestoreSdkBroken = false;
  let _preferRestTransport = false;
  let _restBlockedByAuth = false;

  function hasRestConfig() {
    if (_restBlockedByAuth) return false;
    if (typeof window !== 'undefined' && window._JMPL_FORCE_SDK_ONLY) return false;
    if (typeof fetch !== 'function') return false;
    const cfg = (typeof JMPL_CONFIG !== 'undefined' && JMPL_CONFIG.firebaseConfig) ? JMPL_CONFIG.firebaseConfig : null;
    if (!cfg || !cfg.projectId || !cfg.apiKey) return false;
    // Keep SDK mock behavior intact in unit tests when db is not a real Firestore instance
    if (db && typeof firebase !== 'undefined' && firebase.firestore && typeof firebase.firestore.Firestore === 'function') {
      return (db instanceof firebase.firestore.Firestore) || Boolean(db.app && db.app.options);
    }
    return Boolean(db && db.app && db.app.options);
  }

  function isRestAuthFailure(err) {
    const msg = String((err && err.message) || err || '');
    return /\((401|403)\)/.test(msg);
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    if (typeof AbortController === 'undefined') {
      return await fetch(url, options);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`Cloud request timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function isSdkAssertionError(err) {
    const msg = String((err && err.message) || err || '').toLowerCase();
    return msg.includes('internal assertion failed') || msg.includes('unexpected state');
  }

  function isRecoverableStreamError(err) {
    const msg = String((err && err.message) || err || '').toLowerCase();
    return msg.includes('missing stream token') ||
      msg.includes('stream') ||
      msg.includes('unavailable') ||
      msg.includes('aborted') ||
      msg.includes('internal') ||
      msg.includes('unexpected state');
  }

  async function resetFirestoreWriteStream() {
    // Avoid toggling db.disableNetwork()/enableNetwork() during active writes/listeners,
    // which triggers Firestore 10.8.0 INTERNAL ASSERTION FAILED: Unexpected state.
    return Promise.resolve();
  }

  function fromFirestoreRestValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return String(v.stringValue);
    if ('timestampValue' in v) return String(v.timestampValue);
    if ('arrayValue' in v) {
      const vals = v.arrayValue && Array.isArray(v.arrayValue.values) ? v.arrayValue.values : [];
      return vals.map(fromFirestoreRestValue);
    }
    if ('mapValue' in v) {
      const fields = (v.mapValue && v.mapValue.fields) ? v.mapValue.fields : {};
      const out = {};
      for (const k of Object.keys(fields)) {
        out[k] = fromFirestoreRestValue(fields[k]);
      }
      return out;
    }
    return null;
  }

  function decodeFirestoreRestDoc(doc) {
    if (!doc || !doc.name) return null;
    const id = doc.name.split('/').pop();
    const fields = doc.fields || {};
    const out = { id };
    for (const k of Object.keys(fields)) {
      out[k] = fromFirestoreRestValue(fields[k]);
    }
    return out;
  }

  async function getDocViaRestFallback(table, id) {
    const cfg = (typeof JMPL_CONFIG !== 'undefined' && JMPL_CONFIG.firebaseConfig) ? JMPL_CONFIG.firebaseConfig : null;
    if (!cfg || !cfg.projectId || !cfg.apiKey || typeof fetch !== 'function') {
      throw new Error('Firestore REST read fallback unavailable');
    }
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/(default)/documents/${encodeURIComponent(table)}/${encodeURIComponent(id)}?key=${encodeURIComponent(cfg.apiKey)}`;
    const resp = await fetchWithTimeout(url, { method: 'GET' }, 5000);
    if (resp.status === 404) return { exists: false, id, data: null };
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`REST read failed (${resp.status}): ${txt.slice(0, 160)}`);
    }
    const doc = await resp.json();
    const decoded = decodeFirestoreRestDoc(doc);
    return { exists: Boolean(decoded), id, data: decoded };
  }

  async function queryCollectionWhereViaRestFallback(table, fieldPath, op, value, limit = null) {
    const cfg = (typeof JMPL_CONFIG !== 'undefined' && JMPL_CONFIG.firebaseConfig) ? JMPL_CONFIG.firebaseConfig : null;
    if (!cfg || !cfg.projectId || !cfg.apiKey || typeof fetch !== 'function') {
      throw new Error('Firestore REST query fallback unavailable');
    }
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/(default)/documents:runQuery?key=${encodeURIComponent(cfg.apiKey)}`;
    const structuredQuery = {
      from: [{ collectionId: table }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op,
          value: toFirestoreRestValue(value)
        }
      }
    };
    if (limit) structuredQuery.limit = limit;
    const resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredQuery })
    }, 6000);
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`REST query failed (${resp.status}): ${txt.slice(0, 160)}`);
    }
    const rows = await resp.json();
    if (!Array.isArray(rows)) return [];
    return rows.filter(r => r && r.document).map(r => decodeFirestoreRestDoc(r.document)).filter(Boolean);
  }

  async function queryBatchNoViaRestFallback(cleanUpper) {
    const docs = await queryCollectionWhereViaRestFallback('batches', 'batchNo', 'EQUAL', cleanUpper, 1);
    return docs.length > 0 ? docs[0] : null;
  }

  function toFirestoreRestValue(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return { nullValue: null };
      return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    }
    if (typeof val === 'string') return { stringValue: val };
    if (val instanceof Date) return { timestampValue: val.toISOString() };
    if (Array.isArray(val)) {
      return { arrayValue: { values: val.map(v => toFirestoreRestValue(v)) } };
    }
    if (typeof val === 'object') {
      const fields = {};
      for (const k of Object.keys(val)) {
        if (val[k] !== undefined) fields[k] = toFirestoreRestValue(val[k]);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  async function writeDocViaRestFallback(table, id, payload, operation = 'set') {
    const cfg = (typeof JMPL_CONFIG !== 'undefined' && JMPL_CONFIG.firebaseConfig) ? JMPL_CONFIG.firebaseConfig : null;
    if (!cfg || !cfg.projectId || !cfg.apiKey || typeof fetch !== 'function') {
      throw new Error('Firestore REST fallback unavailable');
    }
    const baseDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/(default)/documents/${encodeURIComponent(table)}/${encodeURIComponent(id)}`;
    if (operation === 'delete') {
      const resp = await fetchWithTimeout(`${baseDocUrl}?key=${encodeURIComponent(cfg.apiKey)}`, { method: 'DELETE' }, 6000);
      if (!resp.ok && resp.status !== 404) {
        const txt = await resp.text().catch(() => '');
        throw new Error(`REST delete failed (${resp.status}): ${txt.slice(0, 160)}`);
      }
      return;
    }
    const clean = sanitizeFirestoreDoc({ ...(payload || {}) });
    delete clean.id;
    const fields = {};
    const maskParams = [];
    for (const k of Object.keys(clean)) {
      fields[k] = toFirestoreRestValue(clean[k]);
      maskParams.push(`updateMask.fieldPaths=${encodeURIComponent('`' + k.replace(/`/g, '') + '`')}`);
    }
    const url = `${baseDocUrl}?key=${encodeURIComponent(cfg.apiKey)}${maskParams.length ? '&' + maskParams.join('&') : ''}`;
    const resp = await fetchWithTimeout(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields })
    }, 6000);
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`REST write failed (${resp.status}): ${txt.slice(0, 200)}`);
    }
  }

  async function commitBatchViaRestFallback(cloudOps) {
    const cfg = (typeof JMPL_CONFIG !== 'undefined' && JMPL_CONFIG.firebaseConfig) ? JMPL_CONFIG.firebaseConfig : null;
    if (!cfg || !cfg.projectId || !cfg.apiKey || typeof fetch !== 'function') {
      throw new Error('Firestore REST batch fallback unavailable');
    }
    const docBase = `projects/${cfg.projectId}/databases/(default)/documents`;
    const url = `https://firestore.googleapis.com/v1/${docBase}:commit?key=${encodeURIComponent(cfg.apiKey)}`;
    for (let i = 0; i < cloudOps.length; i += 400) {
      const chunk = cloudOps.slice(i, i + 400);
      const writes = chunk.map(cop => {
        const name = `${docBase}/${cop.table}/${cop.id}`;
        if (cop.operation === 'delete') {
          return { delete: name };
        }
        const clean = sanitizeFirestoreDoc({ ...(cop.docData || {}) });
        delete clean.id;
        const fields = {};
        const fieldPaths = [];
        for (const k of Object.keys(clean)) {
          fields[k] = toFirestoreRestValue(clean[k]);
          fieldPaths.push('`' + k.replace(/`/g, '') + '`');
        }
        const writeObj = {
          update: { name, fields }
        };
        if (fieldPaths.length > 0) {
          writeObj.updateMask = { fieldPaths };
        }
        return writeObj;
      });
      const resp = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes })
      }, 12000);
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        throw new Error(`REST batch commit failed (${resp.status}): ${txt.slice(0, 200)}`);
      }
    }
  }

  // Resilient Cloud Writer with Stream Recovery, REST Fallback & Timeout
  function syncDocToCloud(table, id, docData, operation = 'set') {
    if (!db) return Promise.resolve();
    if (operation !== 'delete' && isTestEntity(docData, table)) {
      console.warn(`[DB Guard] Blocked syncing test document to Cloud Firestore: ${table}/${id}`, docData);
      return Promise.resolve();
    }
    triggerSyncStateChange(table, true);

    const resolvePayload = () => {
      let payload = docData;
      if (!payload && operation === 'set' && cache[table]) {
        const latest = cache[table].find(r => r && r.id === id);
        if (latest) payload = latest;
      }
      if (payload) {
        payload = sanitizeFirestoreDoc({ ...payload });
        delete payload.id;
      }
      return payload || {};
    };

    const runSingleWrite = () => {
      if (operation === 'delete') {
        return db.collection(table).doc(id).delete();
      }
      return db.collection(table).doc(id).set(resolvePayload(), { merge: true });
    };

    const executeOp = async () => {
      if (hasRestConfig() || _firestoreSdkBroken || _preferRestTransport) {
        try {
          return await writeDocViaRestFallback(table, id, operation === 'delete' ? null : resolvePayload(), operation);
        } catch (restErr) {
          if (isRestAuthFailure(restErr)) {
            _restBlockedByAuth = true;
            return await runSingleWrite();
          }
          throw restErr;
        }
      }
      try {
        const sdkTimeoutMs = table === 'auditSessions' ? 8000 : 2500;
        return await Promise.race([
          runSingleWrite(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), sdkTimeoutMs))
        ]);
      } catch (err) {
        if (isSdkAssertionError(err)) {
          _firestoreSdkBroken = true;
        }
        if (isRecoverableStreamError(err) || isSdkAssertionError(err)) {
          _preferRestTransport = true;
          console.warn(`[DB] Firestore write REST fallback on ${table}/${id}:`, err.message);
          return await writeDocViaRestFallback(table, id, operation === 'delete' ? null : resolvePayload(), operation);
        }
        throw err;
      }
    };

    let opFinished = false;
    let opTimedOut = false;
    const opPromise = Promise.resolve().then(() => executeOp()).then(() => {
      opFinished = true;
      if (opTimedOut) {
        dequeuePendingSync(table, id);
      }
      if (!_connectionHealthy) {
        _connectionHealthy = true;
        _consecutiveFailures = 0;
        triggerSyncStateChange('connection', false);
      }
      triggerSyncStateChange(table, false);
    });

    const timeoutMs = table === 'auditSessions' ? 15000 : 8000;
    const timeoutPromise = new Promise((resolve, reject) => {
      setTimeout(async () => {
        if (!opFinished) {
          try {
            await writeDocViaRestFallback(table, id, operation === 'delete' ? null : resolvePayload(), operation);
            opFinished = true;
            triggerSyncStateChange(table, false);
            resolve();
            return;
          } catch (_) {}
          opTimedOut = true;
          reject(new Error('Cloud sync delayed'));
        }
      }, timeoutMs);
    });

    return Promise.race([opPromise, timeoutPromise]).catch(err => {
      console.warn(`[DB] Cloud sync delayed on ${table}/${id} (${err.message}).`);
      triggerSyncStateChange(table, false);
      throw err;
    });
  }

  function insert(table, record) {
    if (isTestEntity(record, table)) {
      const errMsg = `[DB Guard] Blocked test record insertion in production table "${table}": ${record.batchNo || record.jmrefNo || record.id || 'test entity'}`;
      console.error(errMsg, record);
      if (typeof showToast === 'function') {
        showToast('Test items cannot be saved to the production database.', 'error');
      }
      throw new Error(errMsg);
    }
    assertOnline('insert into ' + table);

    const id = record.id || genId();
    const row = { 
      ...record, 
      id, 
      createdAt: record.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString() 
    };

    // Update local cache & store
    cache[table].push(row);
    rebuildIndexesForTable(table);
    saveLocal(table);

    // Notify local data change listeners immediately
    triggerDataChange(table);

    // Save to Firestore asynchronously with persistent queue retry (never destructively delete local record)
    const docData = sanitizeFirestoreDoc({ ...row });
    delete docData.id;
    if (db) {
      row._syncPromise = syncDocToCloud(table, id, docData, 'set').then(() => {
        dequeuePendingSync(table, id);
      }).catch(err => {
        console.warn(`[DB] Cloud insert delayed for ${table}/${id} (${err.message}). Preserving local record and enqueuing for background retry.`);
        enqueuePendingSync(table, id, 'set', docData);
      });
    } else {
      enqueuePendingSync(table, id, 'set', docData);
    }

    return row;
  }

  function update(table, id, changes) {
    if (isTestEntity(changes, table)) {
      const errMsg = `[DB Guard] Blocked updating record in "${table}" with test data`;
      console.error(errMsg, changes);
      if (typeof showToast === 'function') {
        showToast('Test data cannot be saved to the production database.', 'error');
      }
      throw new Error(errMsg);
    }
    assertOnline('update ' + table);

    const index = cache[table].findIndex(r => r.id === id);
    if (index === -1) return null;

    const previousRow = { ...cache[table][index] };
    const updatedRow = { 
      ...cache[table][index], 
      ...changes, 
      updatedAt: new Date().toISOString() 
    };

    // Update local cache & store
    cache[table][index] = updatedRow;
    rebuildIndexesForTable(table);
    saveLocal(table);

    // Notify local data change listeners immediately
    triggerDataChange(table);

    // Save to Firestore asynchronously with persistent queue retry
    const docDataUpdate = sanitizeFirestoreDoc({ ...updatedRow });
    delete docDataUpdate.id;
    if (db) {
      updatedRow._syncPromise = syncDocToCloud(table, id, docDataUpdate, 'set').then(() => {
        dequeuePendingSync(table, id);
      }).catch(err => {
        console.warn(`[DB] Cloud update delayed for ${table}/${id} (${err.message}). Preserving local changes and enqueuing for background retry.`);
        enqueuePendingSync(table, id, 'set', docDataUpdate);
      });
    } else {
      enqueuePendingSync(table, id, 'set', docDataUpdate);
    }

    return updatedRow;
  }

  function remove(table, id) {
    assertOnline('delete from ' + table);

    const prevItem = cache[table].find(r => r.id === id);
    // Update local cache & store
    cache[table] = cache[table].filter(r => r.id !== id);
    rebuildIndexesForTable(table);
    saveLocal(table);

    // Notify local data change listeners immediately
    triggerDataChange(table);

    // Remove from Firestore asynchronously with rollback on failure
    if (db) {
      syncDocToCloud(table, id, null, 'delete').then(() => {
        dequeuePendingSync(table, id);
      }).catch(err => {
        enqueuePendingSync(table, id, 'delete', null);
        if (err && err.message === 'Cloud sync delayed') {
          console.warn(`[DB] Cloud delete delayed for ${table}/${id}; queued for background retry.`);
          return;
        }
        console.error(`[DB] Cloud delete failed for ${table}/${id}. Restoring local record:`, err);
        if (prevItem) {
          cache[table].push(prevItem);
          rebuildIndexesForTable(table);
          saveLocal(table);
          triggerDataChange(table);
        }
        if (typeof showToast === 'function') {
          showToast(`Cloud delete failed. Restored record in ${table}.`, 'error');
        }
      });
    } else {
      enqueuePendingSync(table, id, 'delete', null);
    }
  }

  const STRICT_ONLINE_TABLES = new Set([
    'batches', 'stageRecords', 'lossTracker', 'rejectionTracker',
    'recheckTracker', 'deliveryChallans', 'productionRecords', 'sales',
    'auditSessions'
  ]);

  function publishBatchSyncSignal(cloudOps, nowIso) {
    if (!db) return;
    const sig = buildBatchSyncSignalPayload(cloudOps, nowIso);
    if (!sig) return;
    db.collection('metadata').doc('batch_sync').set(sig, { merge: true }).catch(() => {});
  }

  async function insertAsync(table, record) {
    if (isTestEntity(record, table)) {
      const errMsg = `[DB Guard] Blocked test record insertion in production table "${table}": ${record.batchNo || record.jmrefNo || record.id || 'test entity'}`;
      console.error(errMsg, record);
      if (typeof showToast === 'function') {
        showToast('Test items cannot be saved to the production database.', 'error');
      }
      throw new Error(errMsg);
    }
    if (!db && typeof navigator !== 'undefined' && navigator.onLine !== false && !isInitialized) {
      await waitForDb(6000);
    }
    const strictOnline = STRICT_ONLINE_TABLES.has(table) && localStorage.getItem('jmpl_db_is_local_backup') !== 'true';
    if (strictOnline) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Offline: Internet connection is required to save changes online.');
      }
      if (!db) {
        await waitForDb(4000);
      }
      if (!db) {
        throw new Error('Cloud database is not connected. Please retry when online.');
      }
    } else {
      assertOnline('insert into ' + table);
    }

    const id = record.id || genId();
    const nowIso = new Date().toISOString();
    const row = {
      ...record,
      id,
      createdAt: record.createdAt || nowIso,
      updatedAt: nowIso
    };

    const docData = sanitizeFirestoreDoc({ ...row });
    delete docData.id;

    if (strictOnline && db) {
      await syncDocToCloud(table, id, docData, 'set');
      dequeuePendingSync(table, id);
      const existingIdx = cache[table].findIndex(r => r.id === id);
      const prevRow = existingIdx >= 0 ? cache[table][existingIdx] : null;
      if (existingIdx >= 0) {
        cache[table][existingIdx] = row;
      } else {
        cache[table].push(row);
      }
      applyIncrementalIndexMutation(table, 'upsert', id, row, prevRow);
      saveLocal(table);
      if (table === 'batches' || table === 'stageRecords') {
        recordMaxUpdatedAt([row]);
        publishBatchSyncSignal([{ table, id, docData }], nowIso);
      }
      triggerDataChange(table);
      return row;
    }

    // Non-strict tables: update local cache & store immediately, retry cloud if needed
    const existingIdx = cache[table].findIndex(r => r.id === id);
    if (existingIdx >= 0) {
      cache[table][existingIdx] = row;
    } else {
      cache[table].push(row);
    }
    rebuildIndexesForTable(table);
    saveLocal(table);
    triggerDataChange(table);

    if (db) {
      try {
        await syncDocToCloud(table, id, docData, 'set');
        dequeuePendingSync(table, id);
      } catch (err) {
        console.warn(`[DB] Cloud insertAsync delayed for ${table}/${id} (${err.message}). Preserving local record and enqueuing for background retry.`);
        enqueuePendingSync(table, id, 'set', docData);
      }
    } else {
      enqueuePendingSync(table, id, 'set', docData);
    }

    return row;
  }

  async function updateAsync(table, id, changes) {
    if (isTestEntity(changes, table)) {
      const errMsg = `[DB Guard] Blocked updating record in "${table}" with test data`;
      console.error(errMsg, changes);
      if (typeof showToast === 'function') {
        showToast('Test data cannot be saved to the production database.', 'error');
      }
      throw new Error(errMsg);
    }
    if (!db && typeof navigator !== 'undefined' && navigator.onLine !== false && !isInitialized) {
      await waitForDb(6000);
    }
    const strictOnline = STRICT_ONLINE_TABLES.has(table) && localStorage.getItem('jmpl_db_is_local_backup') !== 'true';
    if (strictOnline) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Offline: Internet connection is required to update batches online.');
      }
      if (!db) {
        await waitForDb(4000);
      }
      if (!db) {
        throw new Error('Cloud database is not connected. Please retry when online.');
      }
    } else {
      assertOnline('update ' + table);
    }

    const index = cache[table].findIndex(r => r.id === id);
    if (index === -1) return null;

    const nowIso = new Date().toISOString();
    const updatedRow = {
      ...cache[table][index],
      ...changes,
      updatedAt: nowIso
    };

    const docDataUpdate = sanitizeFirestoreDoc({ ...updatedRow });
    delete docDataUpdate.id;

    if (strictOnline && db) {
      await syncDocToCloud(table, id, docDataUpdate, 'set');
      dequeuePendingSync(table, id);
      const prevRow = cache[table][index];
      cache[table][index] = updatedRow;
      applyIncrementalIndexMutation(table, 'upsert', id, updatedRow, prevRow);
      saveLocal(table);
      if (table === 'batches' || table === 'stageRecords') {
        recordMaxUpdatedAt([updatedRow]);
        publishBatchSyncSignal([{ table, id, docData: docDataUpdate }], nowIso);
      }
      triggerDataChange(table);
      return updatedRow;
    }

    // Non-strict tables: update local cache & store immediately
    cache[table][index] = updatedRow;
    rebuildIndexesForTable(table);
    saveLocal(table);
    triggerDataChange(table);

    if (db) {
      try {
        await syncDocToCloud(table, id, docDataUpdate, 'set');
        dequeuePendingSync(table, id);
      } catch (err) {
        console.warn(`[DB] Cloud updateAsync delayed for ${table}/${id} (${err.message}). Preserving local changes and enqueuing for background retry.`);
        enqueuePendingSync(table, id, 'set', docDataUpdate);
      }
    } else {
      enqueuePendingSync(table, id, 'set', docDataUpdate);
    }

    return updatedRow;
  }

  async function removeAsync(table, id) {
    if (!db && typeof navigator !== 'undefined' && navigator.onLine !== false && !isInitialized) {
      await waitForDb(6000);
    }
    const strictOnline = STRICT_ONLINE_TABLES.has(table) && localStorage.getItem('jmpl_db_is_local_backup') !== 'true';
    if (strictOnline) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Offline: Internet connection is required to delete records online.');
      }
      if (!db) {
        await waitForDb(4000);
      }
      if (!db) {
        throw new Error('Cloud database is not connected. Please retry when online.');
      }
      await syncDocToCloud(table, id, null, 'delete');
      dequeuePendingSync(table, id);
      const prevRow = findById(table, id) || cache[table].find(r => r && r.id === id) || null;
      cache[table] = cache[table].filter(r => r.id !== id);
      applyIncrementalIndexMutation(table, 'delete', id, null, prevRow);
      saveLocal(table);
      triggerDataChange(table);
      return;
    }
    assertOnline('delete from ' + table);

    const prevItem = cache[table].find(r => r.id === id);
    cache[table] = cache[table].filter(r => r.id !== id);
    rebuildIndexesForTable(table);
    saveLocal(table);
    triggerDataChange(table);

    if (db) {
      try {
        await syncDocToCloud(table, id, null, 'delete');
        dequeuePendingSync(table, id);
      } catch (err) {
        enqueuePendingSync(table, id, 'delete', null);
        if (err && err.message === 'Cloud sync delayed') {
          console.warn(`[DB] Cloud removeAsync delayed for ${table}/${id}; queued for background retry.`);
          return;
        }
        if (prevItem) {
          cache[table].push(prevItem);
          rebuildIndexesForTable(table);
          saveLocal(table);
          triggerDataChange(table);
        }
        throw err;
      }
    } else {
      enqueuePendingSync(table, id, 'delete', null);
    }
  }

  function normalizeBatchUpdateFields(currentBatch, c) {
    const fields = { ...c };
    if (currentBatch && currentBatch.status === 'missing') {
      fields.missingResolvedAt = fields.missingResolvedAt || new Date().toISOString();
      if (fields.status === undefined) {
        const checkStage = fields.currentStage !== undefined ? fields.currentStage : currentBatch.currentStage;
        fields.status = (checkStage === 'store' ? 'completed' : 'active');
        fields.isArchived = false;
        if (typeof showToast === 'function') {
          showToast(`⚡ Batch ${currentBatch.batchNo || ''} reactivated from Missing to ${fields.status === 'completed' ? 'Completed (Store)' : 'Active'}!`, 'info');
        }
      } else if (fields.status === 'completed') {
        if (typeof showToast === 'function') {
          showToast(`⚡ Batch ${currentBatch.batchNo || ''} reactivated from Missing and moved to Store!`, 'info');
        }
      }
    }
    if (fields.initialQty !== undefined) {
      fields.remainingQty = Number(fields.initialQty) || 0;
    }
    const checkStage = fields.currentStage !== undefined ? fields.currentStage : (currentBatch ? currentBatch.currentStage : undefined);
    const INTERNAL_STAGES = ['post-curing', 'waiting-visual', 'visual', 'gauge', 'quality', 'store'];
    if (INTERNAL_STAGES.includes(checkStage)) {
      fields.vendorId = null;
    }
    const checkStatus = fields.status !== undefined ? fields.status : (currentBatch ? currentBatch.status : undefined);
    const checkRemaining = fields.remainingQty !== undefined
      ? fields.remainingQty
      : (currentBatch && currentBatch.remainingQty !== undefined ? currentBatch.remainingQty : (currentBatch ? currentBatch.initialQty || 0 : 0));

    if (checkStatus === 'rejected') {
      fields.isArchived = true;
    } else if (checkStatus === 'missing') {
      fields.isArchived = true;
    } else if (checkStatus === 'completed' && checkRemaining === 0) {
      fields.isArchived = true;
    } else if (checkStatus === 'completed' && checkRemaining > 0) {
      fields.isArchived = false;
    } else if (checkStatus === 'active') {
      fields.isArchived = false;
    }
    return fields;
  }

  /**
   * Commit multiple inserts/updates/deletes atomically in a single Firestore WriteBatch round-trip,
   * verifying any expectedStage/expectedStatus or new batchNo uniqueness against live Cloud Firestore first,
   * and updating local cache only after Cloud confirmation succeeds (unless in explicit local backup mode).
   * Each op: { type: 'insert'|'update'|'delete', table, id?, record?, changes?, expectedStage?, expectedStatus?, checkCloudDuplicate? }
   */
  async function commitBatchAsync(ops, options = {}) {
    if (!Array.isArray(ops) || ops.length === 0) return [];

    const isLocalBackup = localStorage.getItem('jmpl_db_is_local_backup') === 'true';
    const requireOnline = options.requireOnline !== false && !isLocalBackup;

    if (requireOnline) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Offline: Internet connection is required to move or update batches online.');
      }
      if (!db) {
        await waitForDb(4000);
      }
      if (!db) {
        throw new Error('Cloud database connection unavailable. Please check internet connection and retry.');
      }
    } else {
      if (!db && typeof navigator !== 'undefined' && navigator.onLine !== false && !isInitialized) {
        await waitForDb(4000);
      }
      assertOnline('batch commit');
    }

    for (const op of ops) {
      const payload = op.type === 'insert' ? op.record : (op.type === 'update' ? op.changes : null);
      if (payload && isTestEntity(payload, op.table)) {
        const errMsg = `[DB Guard] Blocked test data in "${op.table}"`;
        console.error(errMsg, payload);
        if (typeof showToast === 'function') showToast('Test items cannot be saved to the production database.', 'error');
        throw new Error(errMsg);
      }
    }

    // Pre-flight live Cloud Firestore guards (prevent stale multi-user overwrites & duplicate batch numbers)
    if (db && requireOnline) {
      const guardChecks = [];
      const useRestPreFlight = () => hasRestConfig() || _firestoreSdkBroken || _preferRestTransport;
      for (const op of ops) {
        if (op.type === 'update' && op.table === 'batches' && op.id && (op.expectedStage !== undefined || op.expectedStatus !== undefined)) {
          guardChecks.push((async () => {
            let exists = false;
            let cloudData = null;
            const readViaSdk = async () => {
              const snap = await Promise.race([
                db.collection('batches').doc(op.id).get({ source: 'server' }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), 1200))
              ]);
              return { exists: snap.exists, data: snap.exists ? { id: snap.id, ...snap.data() } : null };
            };
            if (useRestPreFlight()) {
              try {
                const res = await getDocViaRestFallback('batches', op.id);
                exists = res.exists;
                cloudData = res.data;
              } catch (restErr) {
                if (isRestAuthFailure(restErr)) {
                  _restBlockedByAuth = true;
                  const sdkRes = await readViaSdk();
                  exists = sdkRes.exists;
                  cloudData = sdkRes.data;
                } else {
                  throw restErr;
                }
              }
            } else {
              try {
                const sdkRes = await readViaSdk();
                exists = sdkRes.exists;
                cloudData = sdkRes.data;
              } catch (err) {
                if (isSdkAssertionError(err)) _firestoreSdkBroken = true;
                if (isSdkAssertionError(err) || isRecoverableStreamError(err)) {
                  _preferRestTransport = true;
                  console.warn('[DB] Pre-flight guard REST fallback for batch', op.id, err.message);
                  const res = await getDocViaRestFallback('batches', op.id);
                  exists = res.exists;
                  cloudData = res.data;
                } else {
                  throw err;
                }
              }
            }
            if (!exists || !cloudData) {
              throw new Error('Batch no longer exists in Cloud database.');
            }
            const stageMismatch = op.expectedStage !== undefined && cloudData.currentStage !== op.expectedStage;
            const statusMismatch = op.expectedStatus !== undefined && (Array.isArray(op.expectedStatus) ? !op.expectedStatus.includes(cloudData.status) : cloudData.status !== op.expectedStatus);
            if (stageMismatch || statusMismatch) {
              applyRemoteDocToCache('batches', cloudData.id, cloudData);
              rebuildIndexesForTable('batches');
              saveLocal('batches');
              recordMaxUpdatedAt([cloudData]);
              triggerDataChange('batches');
              throw new Error(`Batch ${cloudData.batchNo || op.id} was already moved to "${cloudData.currentStage}" (${cloudData.status}) by another user. Screen refreshed.`);
            }
            // Refresh cached row with latest cloud snapshot before applying changes
            applyRemoteDocToCache('batches', cloudData.id, cloudData);
          })());
        } else if (op.type === 'insert' && op.table === 'batches' && op.record && op.record.batchNo && op.checkCloudDuplicate !== false) {
          const cleanUpper = String(op.record.batchNo).trim().toUpperCase();
          guardChecks.push((async () => {
            let existingCloudData = null;
            const queryViaSdk = async () => {
              const dupSnap = await Promise.race([
                db.collection('batches').where('batchNo', '==', cleanUpper).limit(1).get({ source: 'server' }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), 1200))
              ]);
              if (dupSnap && !dupSnap.empty) {
                const existingDoc = dupSnap.docs[0];
                return { id: existingDoc.id, ...existingDoc.data() };
              }
              return null;
            };
            if (useRestPreFlight()) {
              try {
                existingCloudData = await queryBatchNoViaRestFallback(cleanUpper);
              } catch (restErr) {
                if (isRestAuthFailure(restErr)) {
                  _restBlockedByAuth = true;
                  existingCloudData = await queryViaSdk();
                } else {
                  throw restErr;
                }
              }
            } else {
              try {
                existingCloudData = await queryViaSdk();
              } catch (err) {
                if (isSdkAssertionError(err)) _firestoreSdkBroken = true;
                if (isSdkAssertionError(err) || isRecoverableStreamError(err)) {
                  _preferRestTransport = true;
                  console.warn('[DB] Duplicate check REST fallback for batchNo', cleanUpper, err.message);
                  existingCloudData = await queryBatchNoViaRestFallback(cleanUpper);
                } else {
                  throw err;
                }
              }
            }
            if (existingCloudData) {
              applyRemoteDocToCache('batches', existingCloudData.id, existingCloudData);
              rebuildIndexesForTable('batches');
              saveLocal('batches');
              triggerDataChange('batches');
              throw new Error(`Duplicate Batch Blocked: Batch No "${cleanUpper}" already exists in Cloud database!`);
            }
          })());
        }
      }
      if (guardChecks.length > 0) {
        await Promise.all(guardChecks);
      }
    }

    const nowIso = new Date().toISOString();
    const touchedTables = new Set();
    const stagedMutations = [];
    const results = [];
    const cloudOps = [];

    for (const op of ops) {
      const table = op.table;
      if (!cache[table]) cache[table] = [];

      if (op.type === 'insert') {
        let rec = { ...(op.record || {}) };
        if ((table === 'stageRecords' || table === 'lossTracker') && rec.batchId) {
          const linkedBatch = findById('batches', rec.batchId);
          const alreadyUpdatingBatch = ops.some(o => o.type === 'update' && o.table === 'batches' && o.id === rec.batchId);
          if (linkedBatch && linkedBatch.status === 'missing' && !alreadyUpdatingBatch) {
            const reactivatedStatus = (table === 'stageRecords' && (rec.movedTo === 'store' || linkedBatch.currentStage === 'store')) ? 'completed' : 'active';
            const bUpd = { ...linkedBatch, status: reactivatedStatus, isArchived: false, missingResolvedAt: nowIso, updatedAt: nowIso };
            stagedMutations.push({ table: 'batches', type: 'upsert', id: linkedBatch.id, row: bUpd });
            const bDoc = sanitizeFirestoreDoc({ ...bUpd });
            delete bDoc.id;
            cloudOps.push({ table: 'batches', id: linkedBatch.id, operation: 'set', docData: bDoc });
            touchedTables.add('batches');
          }
        }
        const id = op.id || rec.id || genId();
        let row = { ...rec, id, createdAt: rec.createdAt || nowIso, updatedAt: nowIso };
        if (table === 'batches') {
          if (row.batchNo) row.batchNo = String(row.batchNo).trim();
          if (row.internalBatchNo == null || row.internalBatchNo === '' || row.isReprocess || row.isLossReprocess) {
            row.internalBatchNo = Batches.nextInternalBatchNo();
          }
          const initQty = Number(row.initialQty) || 0;
          if (row.remainingQty === undefined) row.remainingQty = initQty;
          const st = row.status || 'active';
          if (row.status === undefined) row.status = st;
          if (row.isArchived === undefined) {
            row.isArchived = st === 'rejected' || st === 'missing' || (st === 'completed' && Number(row.remainingQty) === 0);
          }
        }
        stagedMutations.push({ table, type: 'upsert', id, row });
        const docData = sanitizeFirestoreDoc({ ...row });
        delete docData.id;
        cloudOps.push({ table, id, operation: 'set', docData });
        results.push(row);
        touchedTables.add(table);
      } else if (op.type === 'update') {
        const currentRow = findById(table, op.id) || (cache[table] || []).find(r => r && r.id === op.id);
        if (!currentRow) {
          results.push(null);
          continue;
        }
        const normalizedChanges = table === 'batches'
          ? normalizeBatchUpdateFields(currentRow, op.changes || {})
          : { ...(op.changes || {}) };
        const updatedRow = { ...currentRow, ...normalizedChanges, updatedAt: nowIso };
        stagedMutations.push({ table, type: 'upsert', id: op.id, row: updatedRow });
        const docData = sanitizeFirestoreDoc({ ...updatedRow });
        delete docData.id;
        cloudOps.push({ table, id: op.id, operation: 'set', docData });
        results.push(updatedRow);
        touchedTables.add(table);
      } else if (op.type === 'delete') {
        stagedMutations.push({ table, type: 'delete', id: op.id });
        cloudOps.push({ table, id: op.id, operation: 'delete', docData: null });
        results.push(true);
        touchedTables.add(table);
      }
    }

    if (cloudOps.length === 0) return results;

    if (db) {
      triggerSyncStateChange('batch', true);
      let opFinished = false;
      const syncSignal = (touchedTables.has('batches') || touchedTables.has('stageRecords'))
        ? buildBatchSyncSignalPayload(cloudOps, nowIso)
        : null;

      const runBatchWrites = async () => {
        if (syncSignal && cloudOps.length <= 395) {
          const wb = db.batch();
          for (const cop of cloudOps) {
            const ref = db.collection(cop.table).doc(cop.id);
            if (cop.operation === 'delete') wb.delete(ref);
            else wb.set(ref, cop.docData || {}, { merge: true });
          }
          wb.set(db.collection('metadata').doc('batch_sync'), syncSignal, { merge: true });
          await wb.commit();
        } else {
          for (let i = 0; i < cloudOps.length; i += 400) {
            const chunk = cloudOps.slice(i, i + 400);
            const wb = db.batch();
            for (const cop of chunk) {
              const ref = db.collection(cop.table).doc(cop.id);
              if (cop.operation === 'delete') wb.delete(ref);
              else wb.set(ref, cop.docData || {}, { merge: true });
            }
            await wb.commit();
          }
          if (syncSignal) {
            db.collection('metadata').doc('batch_sync').set(syncSignal, { merge: true }).catch(() => {});
          }
        }
      };

      const commitPromise = (async () => {
        const allRestOps = syncSignal
          ? [...cloudOps, { table: 'metadata', id: 'batch_sync', operation: 'set', docData: syncSignal }]
          : cloudOps;
        if (hasRestConfig() || _firestoreSdkBroken || _preferRestTransport) {
          try {
            await commitBatchViaRestFallback(allRestOps);
          } catch (restErr) {
            if (isRestAuthFailure(restErr)) {
              _restBlockedByAuth = true;
              await runBatchWrites();
            } else {
              throw restErr;
            }
          }
        } else {
          try {
            const sdkBatchTimeoutMs = Math.max(2200, Math.ceil(cloudOps.length / 400) * 2200);
            await Promise.race([
              runBatchWrites(),
              new Promise((_, reject) => setTimeout(() => reject(new Error('stream timeout')), sdkBatchTimeoutMs))
            ]);
          } catch (err) {
            if (isSdkAssertionError(err)) {
              _firestoreSdkBroken = true;
            }
            if (isRecoverableStreamError(err) || isSdkAssertionError(err)) {
              _preferRestTransport = true;
              console.warn('[DB] Firestore batch REST fallback:', err.message);
              await commitBatchViaRestFallback(allRestOps);
            } else {
              throw err;
            }
          }
        }
        opFinished = true;
        if (!_connectionHealthy) {
          _connectionHealthy = true;
          _consecutiveFailures = 0;
          triggerSyncStateChange('connection', false);
        }
        triggerSyncStateChange('batch', false);
      })();

      const batchTimeoutMs = Math.max(15000, Math.ceil(cloudOps.length / 400) * 15000);
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => {
          if (!opFinished) {
            reject(new Error('Cloud sync timed out — changes were not saved online. Please check internet connection and retry.'));
          }
        }, batchTimeoutMs);
      });

      try {
        await Promise.race([commitPromise, timeoutPromise]);
        dequeuePendingSyncMany(cloudOps);
      } catch (err) {
        triggerSyncStateChange('batch', false);
        if (requireOnline) {
          console.error('[DB] Online batch commit failed:', err);
          throw err;
        }
        console.warn(`[DB] Batch cloud sync delayed (${err.message}). Queued ${cloudOps.length} ops for background sync.`);
        enqueuePendingSyncMany(cloudOps);
      }
    } else if (!requireOnline) {
      enqueuePendingSyncMany(cloudOps);
    }

    // Apply mutations to local cache & update indexes incrementally without blocking UI thread
    const useIncrementalIdx = stagedMutations.length <= 25;
    for (const mut of stagedMutations) {
      const tbl = mut.table;
      if (!cache[tbl]) cache[tbl] = [];
      let prevRow = null;
      if (mut.type === 'delete') {
        prevRow = findById(tbl, mut.id) || cache[tbl].find(r => r && r.id === mut.id) || null;
        cache[tbl] = cache[tbl].filter(r => r && r.id !== mut.id);
      } else {
        const idx = cache[tbl].findIndex(r => r && r.id === mut.id);
        prevRow = idx >= 0 ? cache[tbl][idx] : null;
        if (idx >= 0) cache[tbl][idx] = mut.row;
        else cache[tbl].push(mut.row);
        if (tbl === 'batches' || tbl === 'stageRecords') {
          recordMaxUpdatedAt([mut.row]);
        }
      }
      if (useIncrementalIdx) {
        applyIncrementalIndexMutation(tbl, mut.type === 'delete' ? 'delete' : 'upsert', mut.id, mut.row, prevRow);
      }
    }

    _lastLocalCommitAt = Date.now();
    for (const table of touchedTables) {
      if (!useIncrementalIdx) {
        rebuildIndexesForTable(table);
      }
      saveLocal(table);
      triggerDataChange(table);
    }

    return results;
  }

  function clearTable(table) {
    cache[table] = [];
    rebuildIndexesForTable(table);
    saveLocal(table);
    if (db) {
      db.collection(table).get().then(snapshot => {
        const batch = db.batch();
        snapshot.docs.forEach(doc => {
          batch.delete(doc.ref);
        });
        return batch.commit();
      }).catch(err => console.error(`Error clearing Firestore collection ${table}:`, err));
    }
  }

  function findById(table, id) { 
    if (!id) return null;
    const tableIdMap = idIndex[table];
    if (tableIdMap && tableIdMap.has(id)) {
      return tableIdMap.get(id);
    }
    return getAll(table).find(r => r.id === id) || null; 
  }
  
  function findWhere(table, predicate) { 
    return getAll(table).filter(predicate); 
  }

  // ── Seed default admin ────────────────────────────────────
  function seedDefaults() {
    const users = getAll('users');
    if (!users.find(u => u.username === 'admin')) {
      const defaultAdmin = {
        id: 'user-admin-default',
        name: 'Administrator',
        username: 'admin',
        password: '0ef400d2c3db25692c34e8b7f53a62a91919686099ed5b4d3daf6c72eda461ab', // SHA-256 of default password
        role: 'admin',
        permissions: ['admin','master','production','cryogenic','deflashing','trimming','post-curing','waiting-visual','visual','gauge','quality','store','stock','report_inventory','report_sales','report_production','report_cryogenic','report_deflashing','report_trimming','report_post_curing','report_waiting_visual','report_visual','report_gauge','report_rejected','report_recheck'],
        active: true
      };
      cache.users.push(defaultAdmin);
      saveLocal('users');
      console.log("[Seeding] Seeded default admin account.");
    }
  }

  // ── USERS ─────────────────────────────────────────────────
  const Users = {
    all: () => getAll('users'),
    find: (id) => findById('users', id),
    findByUsername: (u) => getAll('users').find(r => r.username === u) || null,
    fetchByUsername: async (username) => {
      // First check local cache
      const cached = getAll('users').find(r => r.username === username);
      if (cached) return cached;
      
      if (!db) return null;
      
      try {
        const fetchPromise = db.collection('users').where('username', '==', username).get();
        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), 3000));
        const snapshot = await Promise.race([fetchPromise, timeoutPromise]);
        if (snapshot && !snapshot.empty) {
          const doc = snapshot.docs[0];
          const user = { id: doc.id, ...doc.data() };
          // Add to local cache if not already present
          const existingIdx = cache.users.findIndex(u => u.id === user.id);
          if (existingIdx >= 0) {
            cache.users[existingIdx] = user;
          } else {
            cache.users.push(user);
          }
          saveLocal('users');
          return user;
        }
      } catch (e) {
        console.warn("Firestore fetchByUsername timeout/error:", e.message);
      }
      return getAll('users').find(r => r.username === username) || null;
    },
    insert: (r) => insert('users', r),
    update: (id, c) => update('users', id, c),
    remove: (id) => remove('users', id),
  };

  function syncMouldsForPart(part) {
    if (!part || !part.jmrefNo || !part.moulds || !part.moulds.length) return;
    const existingMoulds = getAll('moulds');
    part.moulds.forEach(m => {
      const mouldNo = Number(m.mouldNo);
      if (isNaN(mouldNo)) return;
      const mouldType = m.mouldType || 'Yet to be assigned';
      const cavity = m.cavities != null && !isNaN(Number(m.cavities)) ? Number(m.cavities) : null;
      const mouldId = `${part.jmrefNo}-${mouldType.toUpperCase().replace(/\s+/g, '_')}-${String(mouldNo).padStart(2, '0')}`;
      const existing = existingMoulds.find(em => em.jmrefNo === part.jmrefNo && Number(em.mouldNo) === mouldNo);
      
      const fields = {
        jmrefNo: part.jmrefNo,
        mouldNo: mouldNo,
        mouldType: mouldType,
        mouldId: mouldId,
        cavity: cavity,
        pmThreshold: existing ? (existing.pmThreshold || 10000) : 10000,
        size: existing ? (existing.size || '300*300') : '300*300',
        make: existing ? (existing.make || 'JMPL') : 'JMPL',
        client: existing ? (existing.client || 'JMPL') : 'JMPL',
        creationDate: existing ? (existing.creationDate || new Date().toISOString().slice(0, 10)) : new Date().toISOString().slice(0, 10),
        layoutDiagram: existing ? (existing.layoutDiagram || '') : '',
        rackDetails: existing ? (existing.rackDetails || '') : '',
        notes: existing ? (existing.notes || '') : ''
      };
      
      if (existing) {
        update('moulds', existing.id, fields);
      } else {
        insert('moulds', fields);
      }
    });
  }

  async function syncMouldsForPartAsync(part) {
    if (!part || !part.jmrefNo || !part.moulds || !part.moulds.length) return;
    const existingMoulds = getAll('moulds');
    for (const m of part.moulds) {
      const mouldNo = Number(m.mouldNo);
      if (isNaN(mouldNo)) continue;
      const mouldType = m.mouldType || 'Yet to be assigned';
      const cavity = m.cavities != null && !isNaN(Number(m.cavities)) ? Number(m.cavities) : null;
      const mouldId = `${part.jmrefNo}-${mouldType.toUpperCase().replace(/\s+/g, '_')}-${String(mouldNo).padStart(2, '0')}`;
      const existing = existingMoulds.find(em => em.jmrefNo === part.jmrefNo && Number(em.mouldNo) === mouldNo);
      
      const fields = {
        jmrefNo: part.jmrefNo,
        mouldNo: mouldNo,
        mouldType: mouldType,
        mouldId: mouldId,
        cavity: cavity,
        pmThreshold: existing ? (existing.pmThreshold || 10000) : 10000,
        size: existing ? (existing.size || '300*300') : '300*300',
        make: existing ? (existing.make || 'JMPL') : 'JMPL',
        client: existing ? (existing.client || 'JMPL') : 'JMPL',
        creationDate: existing ? (existing.creationDate || new Date().toISOString().slice(0, 10)) : new Date().toISOString().slice(0, 10),
        layoutDiagram: existing ? (existing.layoutDiagram || '') : '',
        rackDetails: existing ? (existing.rackDetails || '') : '',
        notes: existing ? (existing.notes || '') : ''
      };
      
      if (existing) {
        await updateAsync('moulds', existing.id, fields);
      } else {
        await insertAsync('moulds', fields);
      }
    }
  }

  // ── INVENTORY MASTER ──────────────────────────────────────
  const Master = {
    all: () => getAll('master'),
    find: (id) => findById('master', id),
    findByJmref: (jmref) => {
      if (!jmref) return null;
      const str = String(jmref).trim();
      const norm = str.replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
      if (masterByJmrefIndex.has(norm)) return masterByJmrefIndex.get(norm);
      if (masterByJmrefIndex.has(str)) return masterByJmrefIndex.get(str);
      return getAll('master').find(r => r.jmrefNo === jmref) || null;
    },
    insert: (r) => {
      const res = insert('master', r);
      syncMouldsForPart(res);
      notifyMasterSync();
      return res;
    },
    update: (id, c) => {
      const res = update('master', id, c);
      syncMouldsForPart(res);
      notifyMasterSync();
      return res;
    },
    remove: (id) => {
      const res = remove('master', id);
      notifyMasterSync();
      return res;
    },
    insertAsync: async (r) => {
      const res = await insertAsync('master', r);
      await syncMouldsForPartAsync(res);
      await notifyMasterSync();
      return res;
    },
    updateAsync: async (id, c) => {
      const res = await updateAsync('master', id, c);
      await syncMouldsForPartAsync(res);
      await notifyMasterSync();
      return res;
    },
    removeAsync: async (id) => {
      const res = await removeAsync('master', id);
      await notifyMasterSync();
      return res;
    },
    notifySync: notifyMasterSync
  };

  // ── SUBCONTRACTORS ────────────────────────────────────────
  const Subcontractors = {
    all: () => getAll('subcontractors'),
    active: () => getAll('subcontractors').filter(r => r && r.active !== false),
    find: (id) => findById('subcontractors', id),
    insert: (r) => insert('subcontractors', r),
    insertAsync: (r) => insertAsync('subcontractors', r),
    update: (id, c) => update('subcontractors', id, c),
    updateAsync: (id, c) => updateAsync('subcontractors', id, c),
    remove: (id) => remove('subcontractors', id),
    removeAsync: (id) => removeAsync('subcontractors', id)
  };

  // ── VENDORS ───────────────────────────────────────────────
  const Vendors = {
    all: () => {
      const list = getAll('vendors');
      if (window.App && typeof App.current === 'string') {
        return list.filter(v => {
          if (!v.name) return false;
          const nameLower = v.name.toLowerCase();
          if (nameLower.includes('chitra trimming')) {
            const allowed = ['master', 'suppliers', 'raw-material', 'delivery-challan', 'dc-jobwork', 'dc-rm-processing', 'trimming', 'admin', 'reports', 'dashboard'];
            return allowed.includes(App.current) || App.current.startsWith('report');
          }
          if (nameLower.includes('shanthi flash')) {
            const allowed = ['master', 'suppliers', 'raw-material', 'delivery-challan', 'dc-jobwork', 'dc-rm-processing', 'admin', 'reports', 'dashboard'];
            return allowed.includes(App.current) || App.current.startsWith('report');
          }
          return true;
        });
      }
      return list;
    },
    active: () => {
      const list = typeof Vendors.all === 'function' ? Vendors.all() : getAll('vendors');
      return list.filter(r => r && r.active !== false);
    },
    byDept: (dept) => {
      const list = getAll('vendors').filter(r => r.department === dept && r.active);
      if (window.App && typeof App.current === 'string') {
        return list.filter(v => {
          if (!v.name) return false;
          const nameLower = v.name.toLowerCase();
          if (nameLower.includes('chitra trimming')) {
            const allowed = ['master', 'suppliers', 'raw-material', 'delivery-challan', 'dc-jobwork', 'dc-rm-processing', 'trimming', 'admin', 'reports', 'dashboard'];
            return allowed.includes(App.current) || App.current.startsWith('report');
          }
          if (nameLower.includes('shanthi flash')) {
            const allowed = ['master', 'suppliers', 'raw-material', 'delivery-challan', 'dc-jobwork', 'dc-rm-processing', 'admin', 'reports', 'dashboard'];
            return allowed.includes(App.current) || App.current.startsWith('report');
          }
          return true;
        });
      }
      return list;
    },
    find: (id) => findById('vendors', id),
    insert: (r) => insert('vendors', r),
    insertAsync: (r) => insertAsync('vendors', r),
    update: (id, c) => update('vendors', id, c),
    updateAsync: (id, c) => updateAsync('vendors', id, c),
    remove: (id) => remove('vendors', id),
    removeAsync: (id) => removeAsync('vendors', id)
  };

  // ── OPERATORS ─────────────────────────────────────────────
  const Operators = {
    all: () => getAll('operators'),
    active: () => getAll('operators').filter(r => r.active),
    find: (id) => findById('operators', id),
    insert: (r) => insert('operators', r),
    update: (id, c) => update('operators', id, c),
  };

  // ── INSPECTORS ────────────────────────────────────────────
  const Inspectors = {
    all: () => getAll('inspectors'),
    active: () => getAll('inspectors').filter(r => r.active),
    find: (id) => findById('inspectors', id),
    insert: (r) => insert('inspectors', r),
    update: (id, c) => update('inspectors', id, c),
  };

  // ── BATCHES ───────────────────────────────────────────────
  const Batches = {
    all: () => getAll('batches').filter(b => !(b.batchNo && (b.batchNo.includes('-REC-') || b.batchNo.includes('REC')))),
    allIncludeArchived: () => getAll('batches').filter(b => !(b.batchNo && (b.batchNo.includes('-REC-') || b.batchNo.includes('REC')))),
    wip: () => [...activeWipBatches],
    active: () => Array.from(activeBatchesMap.values()),
    getBatchesMap: () => batchesByNoIndex,
    find: (idOrNo) => {
      if (!idOrNo) return null;
      let b = findById('batches', idOrNo);
      if (b) return b;
      const str = String(idOrNo).trim();
      if (batchesByNoIndex.has(str)) return batchesByNoIndex.get(str);
      if (batchesByNoIndex.has(str.toUpperCase())) return batchesByNoIndex.get(str.toUpperCase());
      const allRecs = getAll('batches');
      return allRecs.find(x => x.id === idOrNo || x.batchNo === idOrNo || (x.batchNo && x.batchNo.split(' ')[0] === idOrNo)) || null;
    },
    refreshFromCloud: async (batchId) => {
      if (!batchId) return null;
      if (db && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          const snap = await db.collection('batches').doc(batchId).get({ source: 'server' });
          if (snap.exists) {
            const docData = { id: snap.id, ...snap.data() };
            if (!isTestEntity(docData, 'batches')) {
              applyRemoteDocToCache('batches', snap.id, docData);
              rebuildIndexesForTable('batches');
              saveLocalImmediate('batches');
              recordMaxUpdatedAt([docData]);
              triggerDataChange('batches');
              return docData;
            }
          }
        } catch (err) {
          console.warn('Batches.refreshFromCloud error:', err);
        }
      }
      return Batches.find(batchId);
    },
    fetchRemoteByNo: async (batchNoStr) => {
      if (!db || !batchNoStr) return null;
      try {
        const cleanNo = batchNoStr.trim();
        const cleanNoUpper = cleanNo.toUpperCase();
        let found = null;

        const docById = await db.collection('batches').doc(cleanNo).get({ source: 'server' }).catch(() => db.collection('batches').doc(cleanNo).get());
        if (docById.exists) {
          found = { id: docById.id, ...docById.data() };
        } else {
          const snapshot = await db.collection('batches').where('batchNo', '==', cleanNoUpper).limit(5).get({ source: 'server' }).catch(() => db.collection('batches').where('batchNo', '==', cleanNoUpper).limit(5).get());
          snapshot.forEach(doc => {
            found = { id: doc.id, ...doc.data() };
          });
        }

        if (found) {
          applyRemoteDocToCache('batches', found.id, found);
          rebuildIndexesForTable('batches');
          saveLocalImmediate('batches');
          recordMaxUpdatedAt([found]);
        }
        return found;
      } catch(e) {
        console.warn("fetchRemoteByNo error:", e);
        return null;
      }
    },
    searchCloud: async (qStr) => {
      if (!db || !qStr || qStr.trim().length < 2) return [];
      try {
        const clean = qStr.trim();
        const qUpper = clean.toUpperCase();
        const results = [];
        const foundIds = new Set();

        // 1. Direct Document ID lookup
        try {
          const docById = await db.collection('batches').doc(clean).get();
          if (docById.exists) {
            const data = { id: docById.id, ...docById.data() };
            results.push(data);
            foundIds.add(docById.id);
          }
        } catch(e) {}

        // 2. Exact batchNo query
        try {
          const snapExact = await db.collection('batches').where('batchNo', '==', qUpper).limit(10).get();
          snapExact.forEach(doc => {
            if (!foundIds.has(doc.id)) {
              const data = { id: doc.id, ...doc.data() };
              results.push(data);
              foundIds.add(doc.id);
            }
          });
        } catch(e) {}

        // 3. Range batchNo query (prefix matching)
        try {
          const snapRange = await db.collection('batches')
            .where('batchNo', '>=', qUpper)
            .where('batchNo', '<=', qUpper + '\uf8ff')
            .limit(15)
            .get();
          snapRange.forEach(doc => {
            if (!foundIds.has(doc.id)) {
              const data = { id: doc.id, ...doc.data() };
              results.push(data);
              foundIds.add(doc.id);
            }
          });
        } catch(e) {}

        // 4. JMREF No query
        try {
          const snapJm = await db.collection('batches').where('jmrefNo', '==', clean).limit(15).get();
          snapJm.forEach(doc => {
            if (!foundIds.has(doc.id)) {
              const data = { id: doc.id, ...doc.data() };
              results.push(data);
              foundIds.add(doc.id);
            }
          });
        } catch(e) {}

        // Add all found batches into local memory cache
        results.forEach(data => {
          const existingIdx = cache.batches.findIndex(x => x.id === data.id);
          if (existingIdx >= 0) {
            cache.batches[existingIdx] = data;
          } else {
            cache.batches.push(data);
          }
        });

        // Also fetch missing stageRecords in background for any fetched batches
        if (results.length > 0) {
          for (const b of results) {
            try {
              const srSnap = await db.collection('stageRecords').where('batchId', '==', b.id).get();
              srSnap.forEach(doc => {
                const srData = { id: doc.id, ...doc.data() };
                const srIdx = cache.stageRecords.findIndex(x => x.id === doc.id);
                if (srIdx >= 0) {
                  cache.stageRecords[srIdx] = srData;
                } else {
                  cache.stageRecords.push(srData);
                }
              });
            } catch(e) {}
          }
        }

        saveLocal('batches');
        saveLocal('stageRecords');
        rebuildIndexesForTable('batches');
        rebuildIndexesForTable('stageRecords');
        return results;
      } catch(e) {
        console.warn("searchCloud error:", e);
        return [];
      }
    },
    byStage: (stage, searchQuery = '') => {
      const list = batchesByStageIndex.get(stage);
      const res = list ? [...list] : getAll('batches').filter(r => r.currentStage === stage && r.status === 'active' && !r.isArchived && !(r.batchNo && (r.batchNo.includes('-REC-') || r.batchNo.includes('REC'))));
      const cleanQ = String(searchQuery || '').trim().toLowerCase();
      if (cleanQ) {
        const cleanNorm = cleanQ.replace(/[\s\-_]/g, '');
        const existingIds = new Set(res.map(b => b.id));
        const allBatches = getAll('batches');
        for (let i = 0; i < allBatches.length; i++) {
          const b = allBatches[i];
          if (!b || existingIds.has(b.id) || b.status !== 'missing' || b.currentStage !== stage) continue;
          const bNo = String(b.batchNo || '').toLowerCase();
          if (bNo.includes('-rec-') || bNo.includes('rec')) continue;
          const bNoNorm = bNo.replace(/[\s\-_]/g, '');
          const ib = b.internalBatchNo != null ? String(b.internalBatchNo).toLowerCase() : '';
          const jm = String(b.jmrefNo || '').toLowerCase();
          const pt = String(b.partNo || '').toLowerCase();
          if (bNo.includes(cleanQ) || (cleanNorm && bNoNorm.includes(cleanNorm)) || ib.includes(cleanQ) || jm.includes(cleanQ) || pt.includes(cleanQ)) {
            res.push(b);
            existingIds.add(b.id);
          }
        }
      }
      return res.sort((a, b) => ((Number(b.internalBatchNo) || 0) - (Number(a.internalBatchNo) || 0)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    },
    byStatus: (status) => getAll('batches').filter(r => r.status === status && !(r.batchNo && (r.batchNo.includes('-REC-') || r.batchNo.includes('REC')))),

    exists: (batchNo) => {
      if (!batchNo) return false;
      const clean = String(batchNo).trim().toUpperCase();
      return getAll('batches').some(b => b && b.batchNo && b.batchNo.trim().toUpperCase() === clean);
    },
    existsInCloud: async (batchNo) => {
      if (!batchNo) return false;
      const clean = String(batchNo).trim().toUpperCase();
      if (Batches.exists(clean)) return true;
      if (db) {
        try {
          const remote = await Batches.fetchRemoteByNo(clean);
          if (remote) return true;
        } catch(e) {}
      }
      return false;
    },

    insert: (r) => {
      let batchNo = r.batchNo;
      if (!batchNo) {
        batchNo = Batches.nextBatchNo();
      }
      batchNo = String(batchNo).trim();

      // STRICT THUMB RULE: Duplicate Batch numbers are not allowed under any circumstances
      const cleanUpper = batchNo.toUpperCase();
      const existing = getAll('batches').find(b => b && b.batchNo && b.batchNo.trim().toUpperCase() === cleanUpper);
      if (existing) {
        const stageLabel = existing.currentStage || existing.stage || 'unknown';
        const errMsg = `Duplicate Batch Not Allowed: Batch No "${batchNo}" already exists in the system (Stage: ${stageLabel}, Status: ${existing.status})!`;
        if (typeof showToast === 'function') showToast(errMsg, 'error');
        console.error('[DB] Blocked duplicate batch creation:', batchNo, existing);
        throw new Error(errMsg);
      }

      let internalBatchNo = r.internalBatchNo;
      if (internalBatchNo == null || internalBatchNo === '' || r.isReprocess || r.isLossReprocess) {
        internalBatchNo = Batches.nextInternalBatchNo();
      }
      const initialQty = Number(r.initialQty) || 0;
      const status = r.status || 'active';
      const isArchived = status === 'rejected' || (status === 'completed' && initialQty === 0);
      return insert('batches', { 
        ...r, 
        batchNo, 
        internalBatchNo, 
        isArchived, 
        remainingQty: initialQty 
      });
    },
    update: (id, c) => {
      const fields = { ...c };
      const currentBatch = findById('batches', id) || {};

      // Auto-reactivate if a transaction/update occurs on a batch marked 'missing'
      if (currentBatch.status === 'missing') {
        fields.missingResolvedAt = fields.missingResolvedAt || new Date().toISOString();
        if (fields.status === undefined) {
          const checkStage = fields.currentStage !== undefined ? fields.currentStage : currentBatch.currentStage;
          fields.status = (checkStage === 'store' ? 'completed' : 'active');
          fields.isArchived = false;
          if (typeof showToast === 'function') {
            showToast(`⚡ Batch ${currentBatch.batchNo || ''} reactivated from Missing to ${fields.status === 'completed' ? 'Completed (Store)' : 'Active'}!`, 'info');
          }
        } else if (fields.status === 'completed' && typeof showToast === 'function') {
          showToast(`⚡ Batch ${currentBatch.batchNo || ''} reactivated from Missing and moved to Store!`, 'info');
        }
      }
      
      // If updating initialQty, keep remainingQty in sync
      if (fields.initialQty !== undefined) {
        fields.remainingQty = Number(fields.initialQty) || 0;
      }
      
      const checkStage = fields.currentStage !== undefined ? fields.currentStage : currentBatch.currentStage;
      const INTERNAL_STAGES = ['post-curing', 'waiting-visual', 'visual', 'gauge', 'quality', 'store'];
      if (INTERNAL_STAGES.includes(checkStage)) {
        fields.vendorId = null;
      }

      const checkStatus = fields.status !== undefined ? fields.status : currentBatch.status;
      const checkRemaining = fields.remainingQty !== undefined ? fields.remainingQty : (currentBatch.remainingQty !== undefined ? currentBatch.remainingQty : currentBatch.initialQty || 0);
      
      if (checkStatus === 'rejected') {
        fields.isArchived = true;
      } else if (checkStatus === 'missing') {
        fields.isArchived = true;
      } else if (checkStatus === 'completed' && checkRemaining === 0) {
        fields.isArchived = true;
      } else if (checkStatus === 'completed' && checkRemaining > 0) {
        fields.isArchived = false;
      } else if (checkStatus === 'active') {
        fields.isArchived = false;
      }
      
      return update('batches', id, fields);
    },
    insertAsync: async (r) => {
      let batchNo = r.batchNo;
      if (!batchNo) {
        batchNo = Batches.nextBatchNo();
      }
      batchNo = String(batchNo).trim();

      // STRICT THUMB RULE: Duplicate Batch numbers are not allowed under any circumstances
      const cleanUpper = batchNo.toUpperCase();
      const existing = getAll('batches').find(b => b && b.batchNo && b.batchNo.trim().toUpperCase() === cleanUpper);
      if (existing) {
        const stageLabel = existing.currentStage || existing.stage || 'unknown';
        const errMsg = `Duplicate Batch Not Allowed: Batch No "${batchNo}" already exists in the system (Stage: ${stageLabel}, Status: ${existing.status})!`;
        if (typeof showToast === 'function') showToast(errMsg, 'error');
        throw new Error(errMsg);
      }

      // Check directly in cloud Firestore before committing
      if (db) {
        const cloudExists = await Batches.existsInCloud(batchNo);
        if (cloudExists) {
          const errMsg = `Duplicate Batch Not Allowed: Batch No "${batchNo}" already exists in cloud database!`;
          if (typeof showToast === 'function') showToast(errMsg, 'error');
          throw new Error(errMsg);
        }
      }

      let internalBatchNo = r.internalBatchNo;
      if (internalBatchNo == null || internalBatchNo === '' || r.isReprocess || r.isLossReprocess) {
        internalBatchNo = Batches.nextInternalBatchNo();
      }
      const initialQty = Number(r.initialQty) || 0;
      const status = r.status || 'active';
      const isArchived = status === 'rejected' || (status === 'completed' && initialQty === 0);
      return await insertAsync('batches', { 
        ...r, 
        batchNo, 
        internalBatchNo, 
        isArchived, 
        remainingQty: initialQty 
      });
    },
    updateAsync: async (id, c) => {
      const fields = { ...c };
      const currentBatch = findById('batches', id) || {};

      // Auto-reactivate if a transaction/update occurs on a batch marked 'missing'
      if (currentBatch.status === 'missing') {
        fields.missingResolvedAt = fields.missingResolvedAt || new Date().toISOString();
        if (fields.status === undefined) {
          const checkStage = fields.currentStage !== undefined ? fields.currentStage : currentBatch.currentStage;
          fields.status = (checkStage === 'store' ? 'completed' : 'active');
          fields.isArchived = false;
          if (typeof showToast === 'function') {
            showToast(`⚡ Batch ${currentBatch.batchNo || ''} reactivated from Missing to ${fields.status === 'completed' ? 'Completed (Store)' : 'Active'}!`, 'info');
          }
        } else if (fields.status === 'completed' && typeof showToast === 'function') {
          showToast(`⚡ Batch ${currentBatch.batchNo || ''} reactivated from Missing and moved to Store!`, 'info');
        }
      }
      
      // If updating initialQty, keep remainingQty in sync
      if (fields.initialQty !== undefined) {
        fields.remainingQty = Number(fields.initialQty) || 0;
      }
      
      const checkStage = fields.currentStage !== undefined ? fields.currentStage : currentBatch.currentStage;
      const INTERNAL_STAGES = ['post-curing', 'waiting-visual', 'visual', 'gauge', 'quality', 'store'];
      if (INTERNAL_STAGES.includes(checkStage)) {
        fields.vendorId = null;
      }

      const checkStatus = fields.status !== undefined ? fields.status : currentBatch.status;
      const checkRemaining = fields.remainingQty !== undefined ? fields.remainingQty : (currentBatch.remainingQty !== undefined ? currentBatch.remainingQty : currentBatch.initialQty || 0);
      
      if (checkStatus === 'rejected') {
        fields.isArchived = true;
      } else if (checkStatus === 'missing') {
        fields.isArchived = true;
      } else if (checkStatus === 'completed' && checkRemaining === 0) {
        fields.isArchived = true;
      } else if (checkStatus === 'completed' && checkRemaining > 0) {
        fields.isArchived = false;
      } else if (checkStatus === 'active') {
        fields.isArchived = false;
      }
      
      return await updateAsync('batches', id, fields);
    },
    fetchMissingBatchesFromCloud: async () => {
      if (!db) return [];
      try {
        const snap = await db.collection('batches').where('status', '==', 'missing').get();
        let changed = false;
        snap.forEach(doc => {
          const data = { id: doc.id, ...doc.data() };
          const idx = cache.batches.findIndex(b => b.id === doc.id);
          if (idx >= 0) {
            cache.batches[idx] = data;
          } else {
            cache.batches.push(data);
          }
          changed = true;
        });
        if (changed) {
          rebuildIndexesForTable('batches');
          saveLocal('batches');
          if (typeof notifyListeners === 'function') notifyListeners();
        }
      } catch (e) {
        console.warn('fetchMissingBatchesFromCloud error:', e);
      }
    },
    fetchRejectedBatchesFromCloud: async () => {
      if (!db) return [];
      try {
        const snap = await db.collection('batches').where('status', '==', 'rejected').get();
        let changed = false;
        snap.forEach(doc => {
          const data = { id: doc.id, ...doc.data() };
          const idx = cache.batches.findIndex(b => b.id === doc.id);
          if (idx >= 0) {
            cache.batches[idx] = data;
          } else {
            cache.batches.push(data);
          }
          changed = true;
        });
        if (changed) {
          rebuildIndexesForTable('batches');
          saveLocal('batches');
          if (typeof notifyListeners === 'function') notifyListeners();
        }
      } catch (e) {
        console.warn('fetchRejectedBatchesFromCloud error:', e);
      }
    },
    fetchUnarchivedFromCloud: async () => {
      if (!db) return [];
      try {
        const snap = await db.collection('batches').where('isArchived', '==', false).get({ source: 'server' }).catch(() => db.collection('batches').where('isArchived', '==', false).get());
        if (!snap || !snap.docs) return [];
        const bMap = idIndex.batches || new Map();
        const fetchedIds = new Set();
        let changed = false;
        snap.forEach(doc => {
          const data = { id: doc.id, ...doc.data() };
          if (isTestEntity(data, 'batches')) return;
          fetchedIds.add(doc.id);
          const existing = bMap.get(doc.id);
          if (existing) {
            if (
              existing.updatedAt !== data.updatedAt ||
              existing.status !== data.status ||
              existing.currentStage !== data.currentStage ||
              existing.remainingQty !== data.remainingQty ||
              existing.isArchived !== data.isArchived
            ) {
              Object.assign(existing, data);
              changed = true;
            }
          } else {
            cache.batches.push(data);
            changed = true;
          }
        });
        // Reconcile any locally cached unarchived Store/completed batches that were archived/sold out on another device
        const staleCompletedIds = [];
        for (let i = 0; i < cache.batches.length; i++) {
          const b = cache.batches[i];
          if (b && b.status === 'completed' && b.isArchived === false && !fetchedIds.has(b.id)) {
            const hasPending = typeof getPendingSyncQueue === 'function' && getPendingSyncQueue().some(q => q.table === 'batches' && q.id === b.id);
            if (!hasPending) staleCompletedIds.push(b.id);
          }
        }
        if (changed) {
          rebuildIndexesForTable('batches');
          saveLocal('batches');
          triggerDataChange('batches');
        }
        if (staleCompletedIds.length > 0 && typeof syncSpecificBatchesFromCloud === 'function') {
          await syncSpecificBatchesFromCloud(staleCompletedIds).catch(() => {});
        }
        return cache.batches;
      } catch (e) {
        console.warn('fetchUnarchivedFromCloud error:', e);
        return [];
      }
    },
    fetchMissingStageRecordsForActive: async () => {
      if (!db) return;
      try {
        const stageRecs = cache.stageRecords || [];
        const incomingStagesByBatch = new Map();
        for (let i = 0; i < stageRecs.length; i++) {
          const r = stageRecs[i];
          if (!r || !r.batchId) continue;
          const targetStage = r.movedTo || r.toStage || (r.stage === 'store' ? 'store' : null);
          if (targetStage) {
            let stSet = incomingStagesByBatch.get(r.batchId);
            if (!stSet) { stSet = new Set(); incomingStagesByBatch.set(r.batchId, stSet); }
            stSet.add(targetStage);
          }
        }
        const neededIds = [];
        for (let i = 0; i < cache.batches.length; i++) {
          const b = cache.batches[i];
          if (!b || !b.id || b.isArchived) continue;
          if (b.status === 'active' && b.currentStage && b.currentStage !== 'production') {
            const stSet = incomingStagesByBatch.get(b.id);
            if (!stSet || !stSet.has(b.currentStage)) {
              neededIds.push(b.id);
            }
          }
        }
        if (neededIds.length === 0) return;
        let changed = false;
        const srMap = idIndex.stageRecords || new Map();
        for (let i = 0; i < neededIds.length; i += 30) {
          const chunk = neededIds.slice(i, i + 30);
          const snap = await db.collection('stageRecords').where('batchId', 'in', chunk).get().catch(() => null);
          if (snap && snap.docs) {
            snap.forEach(doc => {
              if (!srMap.has(doc.id)) {
                cache.stageRecords.push({ id: doc.id, ...doc.data() });
                changed = true;
              }
            });
          }
        }
        if (changed) {
          rebuildIndexesForTable('stageRecords');
          saveLocal('stageRecords');
          triggerDataChange('stageRecords');
        }
      } catch (e) {
        console.warn('fetchMissingStageRecordsForActive error:', e);
      }
    },
    remove: (id) => remove('batches', id),
    removeAsync: (id) => removeAsync('batches', id),
    getExpectedStage: (batchId) => {
      const VALID_STAGES = new Set(['production', 'cryogenic', 'deflashing', 'waiting-trimming', 'trimming', 'post-curing', 'waiting-visual', 'visual', 'gauge', 'quality', 'store']);
      const recs = StageRecords.byBatch(batchId);
      if (!recs || recs.length === 0) return null;
      let latestRec = null;
      let latestTime = '';
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i];
        if (!r) continue;
        const candidate = r.movedTo || r.toStage || r.stage;
        if (candidate && VALID_STAGES.has(candidate)) {
          const t = r.createdAt || (r.date ? (r.time ? `${r.date}T${r.time}` : r.date) : '');
          if (t >= latestTime) {
            latestTime = t;
            latestRec = r;
          }
        }
      }
      if (!latestRec) return null;
      const expectedStage = latestRec.movedTo || latestRec.toStage || latestRec.stage;
      return { expectedStage, lastRecord: latestRec, recsCount: recs.length };
    },
    STAGE_PROGRESSION_RANK: {
      'production': 10,
      'cryogenic': 20,
      'deflashing': 20,
      'waiting-trimming': 30,
      'trimming': 40,
      'post-curing': 50,
      'waiting-visual': 60,
      'visual': 70,
      'gauge': 80,
      'quality': 90,
      'store': 100,
      'completed': 100
    },
    isVerifiedStageDowngrade: (batch, targetStage, lastRecord) => {
      if (!batch || !targetStage) return false;
      const STAGE_RANK = Batches.STAGE_PROGRESSION_RANK;
      const currentRank = STAGE_RANK[batch.currentStage] || 0;
      const targetRank = STAGE_RANK[targetStage] || 0;
      if (targetRank >= currentRank) return true;

      if (!lastRecord) return false;
      const notesLower = String(lastRecord.notes || '').toLowerCase();
      // Never allow Stock Upload or initial Production records to pull a progressed batch back to production
      if (lastRecord.movedFrom === 'Stock Upload') return false;
      if (targetStage === 'production') {
        const isExplicitAdminRollback = notesLower.includes('changed via batch by admin') && lastRecord.movedFrom === batch.currentStage;
        if (!isExplicitAdminRollback) return false;
      }

      const recTime = lastRecord.createdAt ? new Date(lastRecord.createdAt).getTime() : (lastRecord.date ? new Date(lastRecord.date).getTime() : 0);
      const batchTime = batch.updatedAt ? new Date(batch.updatedAt).getTime() : 0;
      // An older StageRecord from before the batch's last update must never downgrade currentStage
      if (recTime && batchTime && recTime < (batchTime - 60000)) {
        return false;
      }

      const isExplicitBackwardMove = Boolean(
        lastRecord.isRecheck ||
        lastRecord.movedFrom === batch.currentStage ||
        /recheck|rework|reprocess|realignment|changed via batch by admin/.test(notesLower)
      );
      return isExplicitBackwardMove;
    },
    findStageMismatches: () => {
      const batches = activeBatchesMap.size > 0 
        ? Array.from(activeBatchesMap.values()) 
        : getAll('batches').filter(b => b && b.status === 'active' && !b.isArchived);
      const mismatches = [];
      const STAGE_RANK = Batches.STAGE_PROGRESSION_RANK;

      for (let i = 0; i < batches.length; i++) {
        const b = batches[i];
        if (!b || b.status !== 'active' || b.isArchived) continue;
        const bNo = String(b.batchNo || '').toUpperCase();
        if (bNo.includes('STK-ADJ') || bNo.includes('STK_ADJ') || bNo.includes('STKADJ') || bNo.includes('REC-')) continue;
        const info = Batches.getExpectedStage(b.id);
        if (!info || !info.expectedStage || b.currentStage === info.expectedStage) continue;

        // SAFEGUARD: Never downgrade an active batch to an earlier stage (e.g. back to production)
        // when stageRecords are missing/windowed or only reflect initial Stock Upload.
        const currentRank = STAGE_RANK[b.currentStage] || 0;
        const expectedRank = STAGE_RANK[info.expectedStage] || 0;
        if (expectedRank < currentRank && !Batches.isVerifiedStageDowngrade(b, info.expectedStage, info.lastRecord)) {
          continue;
        }

        mismatches.push({
          batch: b,
          currentStage: b.currentStage,
          expectedStage: info.expectedStage,
          lastRecord: info.lastRecord,
          isDowngrade: expectedRank < currentRank
        });
      }
      return mismatches;
    },
    syncStageFromRecords: async (batchId, targetStage, lastRecord, options = {}) => {
      const b = findById('batches', batchId);
      if (!b || !targetStage) return null;
      const STAGE_RANK = Batches.STAGE_PROGRESSION_RANK;
      const currentRank = STAGE_RANK[b.currentStage] || 0;
      const targetRank = STAGE_RANK[targetStage] || 0;
      if (targetRank < currentRank && !options.allowDowngrade && !Batches.isVerifiedStageDowngrade(b, targetStage, lastRecord)) {
        throw new Error(`Refused stage rollback for ${b.batchNo || batchId}: cannot downgrade "${b.currentStage}" to earlier stage "${targetStage}" without an explicit rework/admin record.`);
      }
      const updates = { currentStage: targetStage };
      if (targetStage === 'store') {
        updates.status = 'completed';
        updates.completedAt = (lastRecord && (lastRecord.createdAt || lastRecord.date)) || b.updatedAt || new Date().toISOString();
        updates.remainingQty = (lastRecord && (lastRecord.outputQty || lastRecord.inputQty)) || b.remainingQty || b.initialQty || 0;
      } else if (lastRecord && lastRecord.vendorId !== undefined) {
        updates.vendorId = lastRecord.vendorId || '';
      }
      return await Batches.updateAsync(batchId, updates);
    },
    transitionStageAsync: async (batchId, { toStage, fromStage, inputQty, outputQty, lossQty, vendorId, notes, date, recordedBy, iterationNo }) => {
      const b = findById('batches', batchId);
      if (!b) throw new Error('Batch not found: ' + batchId);

      const from = fromStage || b.currentStage || 'production';
      const record = {
        batchId,
        batchNo: b.batchNo,
        stage: from,
        movedFrom: from,
        movedTo: toStage,
        toStage,
        inputQty: Number(inputQty) || 0,
        outputQty: Number(outputQty) || 0,
        lossQty: Number(lossQty) || 0,
        vendorId: vendorId || '',
        date: date || new Date().toISOString().slice(0, 10),
        notes: notes || '',
        recordedBy: recordedBy || '',
        iterationNo: iterationNo || null
      };

      const batchUpdates = {
        currentStage: toStage,
        vendorId: vendorId !== undefined ? (vendorId || '') : (b.vendorId || '')
      };

      if (toStage === 'store') {
        batchUpdates.status = 'completed';
        batchUpdates.completedAt = new Date().toISOString();
        batchUpdates.remainingQty = outputQty != null ? Number(outputQty) : (b.remainingQty || 0);
        batchUpdates.isArchived = batchUpdates.remainingQty === 0;
      }

      // Execute StageRecord insert and Batch stage update atomically in a single WriteBatch
      const [stageRec, updatedBatch] = await commitBatchAsync([
        { type: 'insert', table: 'stageRecords', record },
        { type: 'update', table: 'batches', id: batchId, changes: batchUpdates }
      ]);

      return { stageRecord: stageRec, batch: updatedBatch };
    },
    deepScanStageMismatches: async (days = 90) => {
      if (db) {
        try {
          const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
          const snap = await db.collection('stageRecords').where('date', '>=', cutoff).get();
          let changed = false;
          const idMap = new Map(cache.stageRecords.map((r, i) => [r.id, i]));
          snap.forEach(doc => {
            const data = { id: doc.id, ...doc.data() };
            const existingIdx = idMap.has(doc.id) ? idMap.get(doc.id) : -1;
            if (existingIdx === -1) {
              idMap.set(doc.id, cache.stageRecords.length);
              cache.stageRecords.push(data);
              changed = true;
            } else {
              cache.stageRecords[existingIdx] = data;
              changed = true;
            }
          });
          if (changed) {
            rebuildIndexesForTable('stageRecords');
            saveLocal('stageRecords');
          }
          if (typeof Batches.fetchMissingStageRecordsForActive === 'function') {
            await Batches.fetchMissingStageRecordsForActive().catch(() => {});
          }
        } catch (err) {
          console.warn('[DB] Deep scan stageRecords warning:', err.message);
        }
      }
      return Batches.findStageMismatches();
    },
    fetchByDateRange: async (from, to) => {
      if (!db) return;
      // If no date range, default to last 30 days
      const startDate = from || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const endDate = to || new Date().toISOString().slice(0, 10);
      
      try {
        const snapshot = await db.collection('batches')
          .where('createdAt', '>=', startDate)
          .where('createdAt', '<=', endDate + 'T23:59:59Z')
          .get();
          
        const list = [];
        snapshot.forEach(doc => {
          list.push({ id: doc.id, ...doc.data() });
        });
        
        // Merge with cache.batches
        const existingIds = new Set(cache.batches.map(b => b.id));
        let changed = false;
        list.forEach(b => {
          if (!existingIds.has(b.id)) {
            cache.batches.push(b);
            changed = true;
          }
        });
        if (changed) {
          rebuildIndexesForTable('batches');
          saveLocal('batches');
        }
      } catch (err) {
        console.error("Error fetching batches by date range:", err);
      }
    },
    fetchByIds: async (ids) => {
      if (!db || !ids || !ids.length) return;
      const uniqueIds = [...new Set(ids)].filter(id => id && !cache.batches.some(b => b.id === id));
      if (!uniqueIds.length) return;
      const chunks = [];
      for (let i = 0; i < uniqueIds.length; i += 10) {
        chunks.push(uniqueIds.slice(i, i + 10));
      }
      try {
        let changed = false;
        for (const chunk of chunks) {
          const snapshot = await db.collection('batches')
            .where(firebase.firestore.FieldPath.documentId(), 'in', chunk)
            .get();
          snapshot.forEach(doc => {
            const data = { id: doc.id, ...doc.data() };
            const existingIdx = cache.batches.findIndex(b => b.id === doc.id);
            if (existingIdx === -1) {
              cache.batches.push(data);
              changed = true;
            } else {
              const cur = cache.batches[existingIdx];
              if (cur.updatedAt !== data.updatedAt || cur.status !== data.status || cur.currentStage !== data.currentStage || cur.remainingQty !== data.remainingQty) {
                cache.batches[existingIdx] = data;
                changed = true;
              }
            }
          });
        }
        if (changed) {
          rebuildIndexesForTable('batches');
          saveLocal('batches');
          triggerDataChange('batches');
          if (typeof window !== 'undefined') {
            const current = window.App?.current;
            if (current) {
              const moduleMap = {
                'cryogenic': { name: 'CryogenicModule', searchId: 'cryo-history-search' },
                'deflashing': { name: 'DeflashingModule', searchId: 'de-history-search' },
                'gauge': { name: 'GaugeModule', searchId: 'gauge-history-search' },
                'post-curing': { name: 'PostCuringModule', searchId: 'pc-history-search' },
                'trimming': { name: 'TrimmingModule', searchId: 'trim-history-search' },
                'visual': { name: 'VisualModule', searchId: 'vis-history-search' },
                'waiting-visual': { name: 'WaitingVisualModule', searchId: 'wv-history-search' },
                'waiting-trimming': { name: 'WaitingTrimmingModule', searchId: 'wt-history-search' }
              };
              const m = moduleMap[current];
              if (m && window[m.name] && typeof window[m.name].filterHistory === 'function') {
                const searchInput = document.getElementById(m.searchId);
                if (searchInput) {
                  window[m.name].filterHistory(searchInput.value || '');
                }
              }
            }
          }
        }
      } catch (err) {
        console.error("Error fetching batches by IDs:", err);
      }
    },
    nextBatchNo: () => {
      const batches = getAll('batches');
      let maxNum = 0;
      batches.forEach(b => {
        if (b.batchNo && b.batchNo.startsWith('JMPL-')) {
          const num = parseInt(b.batchNo.substring(5), 10);
          if (!isNaN(num) && num > maxNum) {
            maxNum = num;
          }
        }
      });
      return 'JMPL-' + String(maxNum + 1).padStart(5, '0');
    },
    nextInternalBatchNo: () => {
      const batches = getAll('batches');
      let maxNum = 0;
      batches.forEach(b => {
        if (b.internalBatchNo != null) {
          const num = Number(b.internalBatchNo);
          if (!isNaN(num) && num > maxNum) {
            maxNum = num;
          }
        }
      });
      return maxNum + 1;
    },
  };

  async function fetchBatchChildRecordsFromCloud(table, batchId, localGetter) {
    if (!batchId) return [];
    if (db) {
      try {
        const query = db.collection(table).where('batchId', '==', batchId);
        const snapshot = await query.get({ source: 'server' }).catch(() => query.get());
        let changed = false;
        snapshot.forEach(doc => {
          const data = { id: doc.id, ...doc.data() };
          const list = cache[table] || (cache[table] = []);
          const existingIdx = list.findIndex(r => r.id === doc.id);
          if (existingIdx >= 0) {
            list[existingIdx] = data;
          } else {
            list.push(data);
            changed = true;
          }
        });
        if (changed || snapshot.size > 0) {
          rebuildIndexesForTable(table);
          saveLocal(table);
        }
      } catch (err) {
        console.warn(`fetchByBatch ${table} error:`, err);
      }
    }
    return localGetter(batchId);
  }

  // ── STAGE RECORDS ─────────────────────────────────────────
  const StageRecords = {
    all: () => getAll('stageRecords'),
    find: (id) => findById('stageRecords', id),
    byBatch: (batchId) => {
      if (!batchId) return [];
      const list = stageRecordsByBatchIndex.get(batchId);
      if (list) return [...list];
      return getAll('stageRecords').filter(r => r.batchId === batchId);
    },
    fetchByBatch: (batchId) => fetchBatchChildRecordsFromCloud('stageRecords', batchId, StageRecords.byBatch),
    byStage: (stage) => {
      let recs = stageRecordsByStageIndex.get(stage);
      if (recs) {
        return [...recs];
      }
      return getAll('stageRecords').filter(r => r.stage === stage);
    },
    byBatchAndStage: (batchId, stage) => {
      const bList = StageRecords.byBatch(batchId);
      return bList.filter(r => r.stage === stage);
    },
    insert: (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          const reactivatedStatus = (r.movedTo === 'store' || b.currentStage === 'store') ? 'completed' : 'active';
          Batches.update(b.id, { status: reactivatedStatus, isArchived: false, missingResolvedAt: new Date().toISOString() });
        }
      }
      return insert('stageRecords', r);
    },
    insertAsync: async (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          const reactivatedStatus = (r.movedTo === 'store' || b.currentStage === 'store') ? 'completed' : 'active';
          await Batches.updateAsync(b.id, { status: reactivatedStatus, isArchived: false, missingResolvedAt: new Date().toISOString() });
        }
      }
      return await insertAsync('stageRecords', r);
    },
    update: (id, c) => update('stageRecords', id, c),
    updateAsync: (id, c) => updateAsync('stageRecords', id, c),
    remove: (id) => remove('stageRecords', id),
    removeAsync: (id) => removeAsync('stageRecords', id),
  };

  // ── LOSS TRACKER ──────────────────────────────────────────
  const LossTracker = {
    all: () => getAll('lossTracker'),
    byStage: (stage) => {
      const list = lossTrackerByStageIndex.get(stage);
      return list ? [...list] : getAll('lossTracker').filter(r => r.stage === stage);
    },
    byBatch: (batchId) => {
      if (!batchId) return [];
      const list = lossTrackerByBatchIndex.get(batchId);
      return list ? [...list] : getAll('lossTracker').filter(r => r.batchId === batchId);
    },
    fetchByBatch: (batchId) => fetchBatchChildRecordsFromCloud('lossTracker', batchId, LossTracker.byBatch),
    insert: (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          Batches.update(b.id, { status: 'active', isArchived: false, missingResolvedAt: new Date().toISOString() });
        }
      }
      return insert('lossTracker', r);
    },
    insertAsync: async (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          await Batches.updateAsync(b.id, { status: 'active', isArchived: false, missingResolvedAt: new Date().toISOString() });
        }
      }
      return await insertAsync('lossTracker', r);
    },
    update: (id, c) => update('lossTracker', id, c),
    updateAsync: (id, c) => updateAsync('lossTracker', id, c),
    remove: (id) => remove('lossTracker', id),
    removeAsync: (id) => removeAsync('lossTracker', id),
    sumByStageAndDate: (stage, from, to) => {
      const list = lossTrackerByStageIndex.get(stage) || getAll('lossTracker').filter(r => r.stage === stage);
      return list.filter(r => (!from || r.date >= from) && (!to || r.date <= to));
    },
  };

  // ── REJECTION TRACKER ─────────────────────────────────────
  const RejectionTracker = {
    all: () => getAll('rejectionTracker'),
    byBatch: (batchId) => getAll('rejectionTracker').filter(r => r.batchId === batchId),
    fetchByBatch: (batchId) => fetchBatchChildRecordsFromCloud('rejectionTracker', batchId, RejectionTracker.byBatch),
    insert: (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          Batches.update(b.id, { status: 'rejected', isArchived: true });
        }
      }
      return insert('rejectionTracker', r);
    },
    insertAsync: async (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          await Batches.updateAsync(b.id, { status: 'rejected', isArchived: true });
        }
      }
      return await insertAsync('rejectionTracker', r);
    },
    remove: (id) => remove('rejectionTracker', id),
    removeAsync: (id) => removeAsync('rejectionTracker', id),
  };

  // ── RECHECK TRACKER ───────────────────────────────────────
  const RecheckTracker = {
    all: () => getAll('recheckTracker'),
    byBatch: (batchId) => getAll('recheckTracker').filter(r => r.batchId === batchId),
    fetchByBatch: (batchId) => fetchBatchChildRecordsFromCloud('recheckTracker', batchId, RecheckTracker.byBatch),
    insert: (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          Batches.update(b.id, { status: 'active', isArchived: false, missingResolvedAt: new Date().toISOString() });
        }
      }
      return insert('recheckTracker', r);
    },
    insertAsync: async (r) => {
      if (r && r.batchId) {
        const b = findById('batches', r.batchId);
        if (b && b.status === 'missing') {
          await Batches.updateAsync(b.id, { status: 'active', isArchived: false, missingResolvedAt: new Date().toISOString() });
        }
      }
      return await insertAsync('recheckTracker', r);
    },
    update: (id, c) => update('recheckTracker', id, c),
    updateAsync: (id, c) => updateAsync('recheckTracker', id, c),
    remove: (id) => remove('recheckTracker', id),
    removeAsync: (id) => removeAsync('recheckTracker', id),
    nextIterationNo: (batchId) => {
      const rechecks = getAll('recheckTracker').filter(r => r.batchId === batchId);
      return rechecks.length + 1;
    },
  };

  // ── STOCK UPLOADS ─────────────────────────────────────────
  const StockUploads = {
    all: () => getAll('stockUploads'),
    byStage: (stage) => getAll('stockUploads').filter(r => r.stage === stage),
    latestByStageAndPart: (stage, partId) => {
      const rows = getAll('stockUploads').filter(r => r.stage === stage && r.partId === partId);
      return rows.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))[0] || null;
    },
    insert: (r) => insert('stockUploads', r),
  };

  // ── MONTHLY PLANS ─────────────────────────────────────────
  const MonthlyPlans = {
    all: () => getAll('monthlyPlans'),
    find: (id) => findById('monthlyPlans', id),
    byMonth: (month) => {
      let plans = getAll('monthlyPlans').filter(r => r.month === month);
      if (plans.length === 0) {
        const master = getAll('master');
        const uniqueJmrefs = [...new Set(master.map(m => m.jmrefNo))].filter(Boolean);
        uniqueJmrefs.forEach(jmref => {
          const newPlan = {
            id: genId(),
            month: month,
            jmrefNo: jmref,
            qty: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          cache.monthlyPlans.push(newPlan);
          if (db) {
            const docData = { ...newPlan };
            delete docData.id;
            db.collection('monthlyPlans').doc(newPlan.id).set(docData).catch(err => {
              console.error(`Error seeding plan for ${jmref} on ${month}:`, err);
            });
          }
        });
        saveLocal('monthlyPlans');
        plans = getAll('monthlyPlans').filter(r => r.month === month);
      }
      return plans;
    },
    byMonthAndJmref: (month, jmrefNo) => {
      MonthlyPlans.byMonth(month);
      return getAll('monthlyPlans').find(r => r.month === month && r.jmrefNo === jmrefNo) || null;
    },
    insert: (r) => insert('monthlyPlans', r),
    update: (id, c) => update('monthlyPlans', id, c),
    remove: (id) => remove('monthlyPlans', id)
  };

  // ── PRINT HISTORY ─────────────────────────────────────────
  const PrintHistory = {
    all: () => getAll('printHistory'),
    find: (id) => findById('printHistory', id),
    insert: (r) => insert('printHistory', r),
    update: (id, c) => update('printHistory', id, c),
    remove: (id) => remove('printHistory', id)
  };

  // ── PRODUCTION SCHEDULES ──────────────────────────────────
  const ProductionSchedules = {
    all: () => getAll('productionSchedules'),
    find: (id) => findById('productionSchedules', id),
    byMonth: (month) => getAll('productionSchedules').filter(r => r.month === month),
    byJmref: (jmrefNo) => getAll('productionSchedules').filter(r => r.jmrefNo === jmrefNo),
    byMonthAndJmref: (month, jmrefNo) => getAll('productionSchedules').filter(r => r.month === month && r.jmrefNo === jmrefNo),
    insert: (r) => insert('productionSchedules', r),
    update: (id, c) => update('productionSchedules', id, c),
    remove: (id) => remove('productionSchedules', id)
  };

  // ── SALES ─────────────────────────────────────────────────
  const Sales = {
    all: () => getAll('sales'),
    byJmref: (jmref) => getAll('sales').filter(r => r.jmrefNo === jmref),
    byDateRange: (from, to) => getAll('sales').filter(r => (!from || r.saleDate >= from) && (!to || r.saleDate <= to)),
    insert: (r) => {
      const res = insert('sales', r);
      
      // Auto FIFO deduction on completed batches in Firestore/local cache
      let qtyToDeduct = Number(r.qty) || 0;
      const normTarget = String(r.jmrefNo || '').trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
      const partNoTarget = String(r.partNo || '').trim().toUpperCase();
      
      // Get all completed, unarchived batches for this jmrefNo / partId / partNo
      const completedBatches = getAll('batches')
        .filter(b => {
          if (b.status !== 'completed' || b.isArchived) return false;
          if (r.partId && b.partId === r.partId) return true;
          if (b.jmrefNo) {
            const bNorm = String(b.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
            if (normTarget && (bNorm === normTarget || String(b.jmrefNo).trim().toUpperCase() === String(r.jmrefNo).trim().toUpperCase())) return true;
          }
          if (partNoTarget && b.partNo && String(b.partNo).trim().toUpperCase() === partNoTarget) return true;
          return false;
        })
        .sort((a, b) => (a.completedAt || a.createdAt || '').localeCompare(b.completedAt || b.createdAt || ''));
        
      for (const batch of completedBatches) {
        if (qtyToDeduct <= 0) break;
        const currentRemaining = batch.remainingQty !== undefined ? Number(batch.remainingQty) : Number(batch.initialQty || 0);
        if (currentRemaining <= 0) continue;
        
        const deduct = Math.min(currentRemaining, qtyToDeduct);
        qtyToDeduct -= deduct;
        
        const newRemaining = currentRemaining - deduct;
        
        // Update batch remainingQty and archive if it hits 0
        Batches.update(batch.id, {
          remainingQty: newRemaining,
          isArchived: newRemaining === 0
        });
      }
      
      return res;
    },
    insertBulk: (recs) => {
      const salesRows = recs.map(r => ({
        ...r,
        id: r.id || genId(),
        createdAt: r.createdAt || new Date().toISOString()
      }));

      const batchesToUpdate = {};
      const batchesCache = [...cache['batches']];

      salesRows.forEach(r => {
        let qtyToDeduct = Number(r.qty) || 0;
        const normTarget = String(r.jmrefNo || '').trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
        const partNoTarget = String(r.partNo || '').trim().toUpperCase();

        const completedBatches = batchesCache
          .filter(b => {
            if (b.status !== 'completed') return false;
            const isArch = batchesToUpdate[b.id] ? batchesToUpdate[b.id].isArchived : b.isArchived;
            if (isArch) return false;

            if (r.partId && b.partId === r.partId) return true;
            if (b.jmrefNo) {
              const bNorm = String(b.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
              if (normTarget && (bNorm === normTarget || String(b.jmrefNo).trim().toUpperCase() === String(r.jmrefNo).trim().toUpperCase())) return true;
            }
            if (partNoTarget && b.partNo && String(b.partNo).trim().toUpperCase() === partNoTarget) return true;
            return false;
          })
          .sort((a, b) => (a.completedAt || a.createdAt || '').localeCompare(b.completedAt || b.createdAt || ''));

        for (const batch of completedBatches) {
          if (qtyToDeduct <= 0) break;

          const currentRemaining = batchesToUpdate[batch.id] !== undefined
            ? batchesToUpdate[batch.id].remainingQty
            : (batch.remainingQty !== undefined ? Number(batch.remainingQty) : Number(batch.initialQty || 0));

          if (currentRemaining <= 0) continue;

          const deduct = Math.min(currentRemaining, qtyToDeduct);
          qtyToDeduct -= deduct;

          const newRemaining = currentRemaining - deduct;
          batchesToUpdate[batch.id] = {
            remainingQty: newRemaining,
            isArchived: newRemaining === 0
          };
        }
      });

      cache['sales'].push(...salesRows);
      rebuildIndexesForTable('sales');
      saveLocal('sales');

      const batchIdsToUpdate = Object.keys(batchesToUpdate);
      batchIdsToUpdate.forEach(id => {
        const idx = cache['batches'].findIndex(b => b.id === id);
        if (idx !== -1) {
          cache['batches'][idx] = {
            ...cache['batches'][idx],
            ...batchesToUpdate[id],
            updatedAt: new Date().toISOString()
          };
        }
      });
      if (batchIdsToUpdate.length > 0) {
        rebuildIndexesForTable('batches');
        saveLocal('batches');
      }

      if (db) {
        const allWrites = [];
        salesRows.forEach(row => {
          const docData = { ...row };
          delete docData.id;
          allWrites.push({
            type: 'set',
            collection: 'sales',
            id: row.id,
            data: docData
          });
        });

        batchIdsToUpdate.forEach(id => {
          const idx = cache['batches'].findIndex(b => b.id === id);
          if (idx !== -1) {
            const docData = { ...cache['batches'][idx] };
            delete docData.id;
            allWrites.push({
              type: 'set',
              collection: 'batches',
              id: id,
              data: docData
            });
          }
        });

        const chunkSize = 400;
        for (let i = 0; i < allWrites.length; i += chunkSize) {
          const chunk = allWrites.slice(i, i + chunkSize);
          const fBatch = db.batch();
          chunk.forEach(w => {
            const docRef = db.collection(w.collection).doc(w.id);
            if (w.type === 'set') {
              fBatch.set(docRef, w.data);
            }
          });
          fBatch.commit().catch(err => {
            console.error(`Firebase bulk batch commit error:`, err);
          });
        }
      }

      return salesRows;
    },
    getFifoStock: (jmrefNo, partId) => {
      const normTarget = String(jmrefNo || '').trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
      const batches = getAll('batches').filter(b => {
        if (b.status !== 'completed' || b.isArchived || b.status === 'missing') return false;
        if (partId && b.partId === partId) return true;
        if (b.jmrefNo) {
          const bNorm = String(b.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (normTarget && (bNorm === normTarget || String(b.jmrefNo).trim().toUpperCase() === String(jmrefNo).trim().toUpperCase())) return true;
        }
        return false;
      });
      return batches.sort((a, b) => (a.completedAt || '').localeCompare(b.completedAt || ''));
    },
  };

  // ── STORE INVENTORY ───────────────────────────────────────
  const StoreInventory = {
    allParts: () => {
      if (_memoStoreInventory) return _memoStoreInventory;
      const master = getAll('master');
      const storeStageRecs = stageRecordsByStageIndex.get('store') || [];
      const batches = getAll('batches');
      const sales = getAll('sales');

      // Pre-index store stage records by batchId: batchId -> inputQty (using 3,849 store records instead of 24,776)
      const storeQtyByBatchId = new Map();
      for (let i = 0; i < storeStageRecs.length; i++) {
        const r = storeStageRecs[i];
        if (r && r.batchId && !storeQtyByBatchId.has(r.batchId)) {
          storeQtyByBatchId.set(r.batchId, r.inputQty !== undefined ? Number(r.inputQty) : null);
        }
      }

      // Pre-index master parts by partId and by normalized jmrefNo
      const masterById = new Map();
      const masterByJmrefNorm = new Map();
      for (let i = 0; i < master.length; i++) {
        const m = master[i];
        if (m.id) masterById.set(m.id, m);
        if (m.jmrefNo) {
          const norm = String(m.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (norm && !masterByJmrefNorm.has(norm)) masterByJmrefNorm.set(norm, m);
        }
      }

      const recByMasterId = new Map();
      for (let i = 0; i < batches.length; i++) {
        const b = batches[i];
        if (b.status === 'missing' || b.isArchived) continue;
        if (b.status !== 'completed' && b.currentStage !== 'store') continue;
        if (b.notes && (b.notes.includes('Closed via stock') || b.notes.includes('Zeroed via stock') || b.notes.includes('zeroing'))) continue;

        const storeVal = storeQtyByBatchId.get(b.id);
        const qty = (storeVal !== undefined && storeVal !== null) ? storeVal : Number(b.initialQty || 0);

        let target = null;
        if (b.partId && masterById.has(b.partId)) {
          target = masterById.get(b.partId);
        } else if (b.jmrefNo) {
          const bNorm = String(b.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (bNorm && masterByJmrefNorm.has(bNorm)) {
            target = masterByJmrefNorm.get(bNorm);
          }
        }

        if (target && target.id) {
          recByMasterId.set(target.id, (recByMasterId.get(target.id) || 0) + qty);
        }
      }

      const soldByMasterId = new Map();
      for (let i = 0; i < sales.length; i++) {
        const s = sales[i];
        const qty = Number(s.qty) || 0;

        let target = null;
        if (s.partId && masterById.has(s.partId)) {
          target = masterById.get(s.partId);
        } else if (s.jmrefNo) {
          const sNorm = String(s.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (sNorm && masterByJmrefNorm.has(sNorm)) {
            target = masterByJmrefNorm.get(sNorm);
          }
        }

        if (target && target.id) {
          soldByMasterId.set(target.id, (soldByMasterId.get(target.id) || 0) + qty);
        }
      }

      _memoStoreInventory = master.map(m => {
        const totalReceived = recByMasterId.get(m.id) || 0;
        const totalSold = soldByMasterId.get(m.id) || 0;
        const available = Math.max(0, totalReceived - totalSold);
        return {
          ...m,
          totalReceived,
          totalSold,
          available
        };
      });

      _memoStoreInventoryById.clear();
      _memoStoreInventoryByJmref.clear();
      for (let i = 0; i < _memoStoreInventory.length; i++) {
        const item = _memoStoreInventory[i];
        if (item.id) _memoStoreInventoryById.set(item.id, item);
        if (item.jmrefNo) {
          const norm = String(item.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (norm && !_memoStoreInventoryByJmref.has(norm)) {
            _memoStoreInventoryByJmref.set(norm, item);
          }
        }
      }

      return _memoStoreInventory;
    },

    availableByJmref: (jmrefNo, partId) => {
      StoreInventory.allParts();
      if (partId && _memoStoreInventoryById.has(partId)) {
        return _memoStoreInventoryById.get(partId).available;
      }
      const normTarget = String(jmrefNo || '').trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
      if (normTarget && _memoStoreInventoryByJmref.has(normTarget)) {
        return _memoStoreInventoryByJmref.get(normTarget).available;
      }

      // Fallback for non-master items: direct computation using indexed batch lookups
      const batches = getAll('batches');
      const sales = getAll('sales');
      let totalReceived = 0;
      batches.forEach(b => {
        if (b.status === 'missing' || b.isArchived) return;
        if (b.status !== 'completed' && b.currentStage !== 'store') return;
        if (b.notes && (b.notes.includes('Closed via stock') || b.notes.includes('Zeroed via stock') || b.notes.includes('zeroing'))) return;
        let isMatch = false;
        if (partId && b.partId === partId) isMatch = true;
        if (b.jmrefNo) {
          const bNorm = String(b.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (normTarget && bNorm === normTarget) isMatch = true;
        }
        if (isMatch) {
          const bRecs = stageRecordsByBatchIndex.get(b.id) || [];
          const storeRecs = bRecs.filter(r => r.stage === 'store');
          const storeQty = storeRecs.length ? (storeRecs[0].inputQty !== undefined ? Number(storeRecs[0].inputQty) : Number(b.initialQty || 0)) : Number(b.initialQty || 0);
          totalReceived += storeQty;
        }
      });
      let totalSold = 0;
      sales.forEach(s => {
        let isMatch = false;
        if (partId && s.partId === partId) isMatch = true;
        if (s.jmrefNo) {
          const sNorm = String(s.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (normTarget && sNorm === normTarget) isMatch = true;
        }
        if (isMatch) totalSold += Number(s.qty) || 0;
      });
      return Math.max(0, totalReceived - totalSold);
    },
  };

  // ── PRODUCTION OPERATOR RECORDS ───────────────────────────
  const ProductionRecords = {
    all: () => getAll('productionRecords'),
    byBatch: (batchId) => getAll('productionRecords').filter(r => r.batchId === batchId),
    byOperator: (operatorId) => getAll('productionRecords').filter(r => r.operatorId === operatorId),
    insert: (r) => insert('productionRecords', r),
    insertAsync: (r) => insertAsync('productionRecords', r),
    update: (id, c) => update('productionRecords', id, c),
    updateAsync: (id, c) => updateAsync('productionRecords', id, c),
    remove: (id) => remove('productionRecords', id),
    removeAsync: (id) => removeAsync('productionRecords', id),
  };

  // ── MOULDS ────────────────────────────────────────────────
  const Moulds = {
    all: () => getAll('moulds'),
    find: (id) => findById('moulds', id),
    byJmref: (jmrefNo) => getAll('moulds').filter(r => r.jmrefNo === jmrefNo),
    insert: (r) => insert('moulds', r),
    update: (id, c) => update('moulds', id, c),
    remove: (id) => remove('moulds', id)
  };

  // ── MOULD MOVEMENTS ───────────────────────────────────────
  const MouldMovements = {
    all: () => getAll('mouldMovements'),
    find: (id) => findById('mouldMovements', id),
    byMould: (mouldId) => getAll('mouldMovements').filter(r => r.mouldId === mouldId).sort((a,b) => (b.movementDate||'').localeCompare(a.movementDate||'')),
    insert: (r) => insert('mouldMovements', r),
    update: (id, c) => update('mouldMovements', id, c),
    remove: (id) => remove('mouldMovements', id)
  };

  // ── MOULD MAINTENANCE ─────────────────────────────────────
  const MouldMaintenance = {
    all: () => getAll('mouldMaintenance'),
    find: (id) => findById('mouldMaintenance', id),
    byMould: (mouldId) => getAll('mouldMaintenance').filter(r => r.mouldId === mouldId).sort((a,b) => (b.maintenanceDate||'').localeCompare(a.maintenanceDate||'')),
    insert: (r) => insert('mouldMaintenance', r),
    update: (id, c) => update('mouldMaintenance', id, c),
    remove: (id) => remove('mouldMaintenance', id)
  };

  const Tasks = {
    all: () => getAll('tasks'),
    find: (id) => findById('tasks', id),
    fetchFromCloud: async () => {
      if (!db) return getAll('tasks');
      try {
        const snap = await db.collection('tasks').get();
        if (snap && snap.docs) {
          cache.tasks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('tasks');
          saveLocal('tasks');
          triggerDataChange('tasks');
        }
      } catch (e) {
        console.warn('[DB] Tasks.fetchFromCloud error:', e);
      }
      return getAll('tasks');
    },
    insert: (r) => insert('tasks', r),
    insertAsync: (r) => insertAsync('tasks', r),
    update: (id, c) => update('tasks', id, c),
    updateAsync: (id, c) => updateAsync('tasks', id, c),
    remove: (id) => remove('tasks', id),
    removeAsync: (id) => removeAsync('tasks', id)
  };

  // ── AUDIT SESSIONS & RECORDS ──────────────────────────────
  const AuditSessions = {
    all: () => getAll('auditSessions'),
    find: (id) => findById('auditSessions', id),
    active: () => getAll('auditSessions').filter(s => s.status === 'in_progress'),
    fetchRemote: async () => {
      if (!db) return getAll('auditSessions');
      try {
        const snap = await db.collection('auditSessions').get();
        if (snap && snap.docs) {
          cache.auditSessions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('auditSessions');
          saveLocal('auditSessions');
          triggerDataChange('auditSessions');
        }
      } catch (e) {
        console.warn('fetchRemote auditSessions error:', e);
      }
      return getAll('auditSessions');
    },
    insert: (r) => insert('auditSessions', r),
    insertAsync: (r) => insertAsync('auditSessions', r),
    update: (id, c) => update('auditSessions', id, c),
    updateAsync: (id, c) => updateAsync('auditSessions', id, c),
    remove: (id) => remove('auditSessions', id),
    removeAsync: (id) => removeAsync('auditSessions', id)
  };

  let _activeAuditSessionListener = null;
  let _activeAuditSessionId = null;
  let _auditSessionsListener = null;
  let _deliveryChallansListener = null;

  const AuditRecords = {
    all: () => getAll('auditRecords'),
    find: (id) => findById('auditRecords', id),
    bySession: (sessionId) => getAll('auditRecords').filter(r => r.sessionId === sessionId),
    fetchSessionCloudIds: async (sessionId) => {
      if (!sessionId || !db) return [];
      try {
        const snap = await db.collection('auditRecords').where('sessionId', '==', sessionId).get();
        return snap && snap.docs ? snap.docs.map(d => d.id) : [];
      } catch (e) {
        console.warn('[DB] fetchSessionCloudIds error:', e);
        return [];
      }
    },
    fetchBySession: async (sessionId) => {
      if (!sessionId) return [];
      if (_activeAuditSessionId === sessionId && _activeAuditSessionListener) {
        return AuditRecords.bySession(sessionId);
      }
      if (_activeAuditSessionListener) {
        try { _activeAuditSessionListener(); } catch(e) {}
        _activeAuditSessionListener = null;
        _activeAuditSessionId = null;
      }
      if (!db) {
        return AuditRecords.bySession(sessionId);
      }
      try {
        _activeAuditSessionId = sessionId;
        const q = db.collection('auditRecords').where('sessionId', '==', sessionId);
        _activeAuditSessionListener = q.onSnapshot(snap => {
          const list = [];
          snap.forEach(doc => {
            list.push({ id: doc.id, ...doc.data() });
          });
          const otherRecords = (cache.auditRecords || []).filter(r => r.sessionId !== sessionId);
          cache.auditRecords = [...otherRecords, ...list];
          rebuildIndexesForTable('auditRecords');
          saveLocal('auditRecords');
          triggerDataChange('auditRecords');
          if (list.length > 0 && typeof Batches !== 'undefined' && typeof Batches.fetchByIds === 'function') {
            const refBatchIds = list.map(r => r.batchId).filter(Boolean);
            if (refBatchIds.length > 0) {
              Batches.fetchByIds(refBatchIds).catch(() => {});
            }
          }
        }, err => {
          console.warn("[DB] AuditRecords session listener error:", err);
        });
        return AuditRecords.bySession(sessionId);
      } catch(err) {
        console.warn("[DB] fetchBySession error:", err);
        return AuditRecords.bySession(sessionId);
      }
    },
    fetchAll: async () => {
      if (!db) return AuditRecords.all();
      try {
        const snap = await db.collection('auditRecords').get();
        const list = [];
        snap.forEach(doc => {
          list.push({ id: doc.id, ...doc.data() });
        });
        cache.auditRecords = list;
        rebuildIndexesForTable('auditRecords');
        saveLocal('auditRecords');
        return list;
      } catch(err) {
        console.warn("[DB] AuditRecords fetchAll error:", err);
        return AuditRecords.all();
      }
    },
    stopSessionListener: () => {
      if (_activeAuditSessionListener) {
        try { _activeAuditSessionListener(); } catch(e) {}
        _activeAuditSessionListener = null;
        _activeAuditSessionId = null;
      }
    },
    insert: (r) => insert('auditRecords', r),
    update: (id, c) => update('auditRecords', id, c),
    remove: (id) => remove('auditRecords', id)
  };

  const DeliveryChallans = {
    all: () => getAll('deliveryChallans'),
    find: (id) => findById('deliveryChallans', id),
    fetchFromCloud: async () => {
      if (!db) return getAll('deliveryChallans');
      try {
        const snap = await db.collection('deliveryChallans').get();
        if (snap && snap.docs && snap.docs.length > 0) {
          const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          cache.deliveryChallans = list;
          rebuildIndexesForTable('deliveryChallans');
          saveLocal('deliveryChallans');
          triggerDataChange('deliveryChallans');
        }
      } catch(e) {
        console.warn("[DB] DeliveryChallans.fetchFromCloud error:", e);
      }
      return getAll('deliveryChallans');
    },
    insert: (r) => insert('deliveryChallans', r),
    insertAsync: (r) => insertAsync('deliveryChallans', r),
    update: (id, c) => update('deliveryChallans', id, c),
    updateAsync: (id, c) => updateAsync('deliveryChallans', id, c),
    remove: (id) => remove('deliveryChallans', id),
    removeAsync: (id) => removeAsync('deliveryChallans', id)
  };

  const GrnRecords = {
    all: () => getAll('grnRecords').sort((a,b) => (b.createdAt || b.grnDate || '').localeCompare(a.createdAt || a.grnDate || '')),
    find: (id) => findById('grnRecords', id),
    byGrnNo: (no) => getAll('grnRecords').find(g => g.grnNo && g.grnNo.trim().toUpperCase() === String(no).trim().toUpperCase()),
    nextGrnNo: () => {
      const year = new Date().getFullYear();
      const list = getAll('grnRecords');
      let maxNum = 0;
      const prefix = `GRN-${year}-`;
      list.forEach(g => {
        if (g.grnNo && g.grnNo.startsWith(prefix)) {
          const num = parseInt(g.grnNo.substring(prefix.length), 10);
          if (!isNaN(num) && num > maxNum) maxNum = num;
        } else if (g.grnNo && g.grnNo.startsWith('GRN-')) {
          const parts = g.grnNo.split('-');
          const last = parseInt(parts[parts.length - 1], 10);
          if (!isNaN(last) && last > maxNum) maxNum = last;
        }
      });
      return `${prefix}${String(maxNum + 1).padStart(4, '0')}`;
    },
    fetchFromCloud: async () => {
      if (!db) return getAll('grnRecords');
      try {
        const snap = await db.collection('grnRecords').get();
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.grnRecords = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('grnRecords');
          saveLocal('grnRecords');
          triggerDataChange('grnRecords');
        }
      } catch(e) {
        console.warn("[DB] GrnRecords.fetchFromCloud error:", e);
      }
      return getAll('grnRecords');
    },
    insert: (r) => insert('grnRecords', r),
    insertAsync: (r) => insertAsync('grnRecords', r),
    update: (id, c) => update('grnRecords', id, c),
    updateAsync: (id, c) => updateAsync('grnRecords', id, c),
    remove: (id) => remove('grnRecords', id),
    removeAsync: (id) => removeAsync('grnRecords', id)
  };

  const RawMaterials = {
    all: () => getAll('rawMaterials'),
    find: (id) => findById('rawMaterials', id),
    byCode: (code) => getAll('rawMaterials').find(m => m.code && m.code.trim().toUpperCase() === String(code).trim().toUpperCase()),
    fetchFromCloud: async () => {
      if (!db) return getAll('rawMaterials');
      try {
        const snap = await db.collection('rawMaterials').get();
        if (snap && snap.docs && snap.docs.length > 0) {
          cache.rawMaterials = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          rebuildIndexesForTable('rawMaterials');
          saveLocal('rawMaterials');
          triggerDataChange('rawMaterials');
        }
      } catch(e) {
        console.warn("[DB] RawMaterials.fetchFromCloud error:", e);
      }
      return getAll('rawMaterials');
    },
    insert: (r) => insert('rawMaterials', r),
    insertAsync: (r) => insertAsync('rawMaterials', r),
    update: (id, c) => update('rawMaterials', id, c),
    updateAsync: (id, c) => updateAsync('rawMaterials', id, c),
    remove: (id) => remove('rawMaterials', id),
    removeAsync: (id) => removeAsync('rawMaterials', id)
  };

  const AuditLogs = {
    all: () => getAll('auditLogs').sort((a,b) => (b.timestamp||'').localeCompare(a.timestamp||'')),
    log: (action, category, details, username) => {
      let uname = username;
      if (!uname && typeof Auth !== 'undefined') {
        const sess = Auth.getSession();
        uname = sess ? sess.username : 'system';
      }
      const entry = {
        action: String(action || 'Action'),
        category: String(category || 'system'),
        details: String(details || ''),
        username: String(uname || 'system'),
        timestamp: new Date().toISOString()
      };
      return insert('auditLogs', entry);
    }
  };

  function exportBackupJSON() {
    const backupData = {};
    const collections = Object.keys(cache);
    
    collections.forEach(table => {
      if (table === 'users') {
        backupData[table] = (cache[table] || []).map(u => {
          const safeUser = { ...u };
          delete safeUser.password;
          return safeUser;
        });
      } else {
        backupData[table] = cache[table] || [];
      }
    });

    return JSON.stringify(backupData, null, 2);
  }

  function importBackupJSON(jsonStr) {
    try {
      const data = JSON.parse(jsonStr);
      const collections = Object.keys(cache);
      
      collections.forEach(table => {
        if (Array.isArray(data[table])) {
          localStorage.setItem('jmpl_backup_' + table, JSON.stringify(data[table]));
        } else {
          localStorage.setItem('jmpl_backup_' + table, JSON.stringify([]));
        }
      });
      return { ok: true };
    } catch (e) {
      console.error(e);
      return { ok: false, error: e.message };
    }
  }

  async function restoreToOnlineDB(jsonStr) {
    if (!db) {
      return { ok: false, error: "Database not connected to Cloud Firestore." };
    }
    
    try {
      const data = JSON.parse(jsonStr);
      const collections = Object.keys(cache);
      
      // Validate backup arrays
      for (const table of collections) {
        if (data[table] !== undefined && !Array.isArray(data[table])) {
          return { ok: false, error: `Invalid backup format: "${table}" must be an array.` };
        }
      }
      
      for (const table of collections) {
        if (!Array.isArray(data[table])) continue;
        
        console.log(`Restoring table "${table}" to Firestore...`);
        
        // Delete existing docs in Firestore
        const snapshot = await db.collection(table).get();
        let batch = db.batch();
        let writeCount = 0;
        
        for (const doc of snapshot.docs) {
          batch.delete(doc.ref);
          writeCount++;
          if (writeCount >= 400) {
            await batch.commit();
            batch = db.batch();
            writeCount = 0;
          }
        }
        if (writeCount > 0) {
          await batch.commit();
        }
        
        // Write new docs in Firestore
        batch = db.batch();
        writeCount = 0;
        const localData = data[table];
        
        for (const item of localData) {
          const docId = item.id || genId();
          const docRef = db.collection(table).doc(docId);
          const docData = { ...item };
          delete docData.id;
          batch.set(docRef, docData);
          writeCount++;
          if (writeCount >= 400) {
            await batch.commit();
            batch = db.batch();
            writeCount = 0;
          }
        }
        if (writeCount > 0) {
          await batch.commit();
        }
        
        cache[table] = localData;
        localStorage.setItem('jmpl_' + table, JSON.stringify(localData));
      }
      
      return { ok: true };
    } catch (e) {
      console.error("Cloud restore failed:", e);
      return { ok: false, error: e.message };
    }
  }

  async function reconcileStockBulk(adjustmentsToApply) {
    const now = new Date();
    const timeStr = now.toISOString().slice(0, 10);
    const ts = now.getTime();

    const batchesToAdd = [];
    const stageRecordsToAdd = [];
    const salesToAdd = [];

    adjustmentsToApply.forEach((adj, idx) => {
      const physical = Number(adj.physical);
      if (isNaN(physical) || physical < 0) return;

      const currentSysQty = StoreInventory.availableByJmref(adj.jmref, adj.partId);
      const diff = physical - currentSysQty;

      if (diff > 0) {
        const uniqueId = genId();
        const batchNo = `STK-ADJ-${adj.jmref}-${ts.toString().slice(-4)}${idx + 1}`;
        const batchRow = {
          id: uniqueId,
          batchNo,
          jmrefNo: adj.jmref,
          partNo: adj.partNo,
          partId: adj.partId,
          initialQty: diff,
          remainingQty: diff,
          currentStage: 'store',
          status: 'completed',
          completedAt: now.toISOString(),
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          notes: `Direct Store Stock Reconciliation: Added +${diff} pcs to match physical count (${physical} pcs)`
        };
        batchesToAdd.push(batchRow);

        const stageRow = {
          id: genId(),
          batchId: uniqueId,
          batchNo,
          jmrefNo: adj.jmref,
          partNo: adj.partNo,
          partId: adj.partId,
          stage: 'store',
          inputQty: diff,
          outputQty: diff,
          lossQty: 0,
          date: timeStr,
          timestamp: now.toISOString(),
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          notes: `Stock Reconciliation Credit`
        };
        stageRecordsToAdd.push(stageRow);
      } else if (diff < 0) {
        const debitQty = Math.abs(diff);
        const salesRow = {
          id: genId(),
          date: timeStr,
          saleDate: timeStr,
          jmrefNo: adj.jmref,
          partNo: adj.partNo,
          partId: adj.partId,
          qty: debitQty,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          notes: `Direct Store Stock Reconciliation: Deducted -${debitQty} pcs to match physical count (${physical} pcs)`
        };
        salesToAdd.push(salesRow);
      }
    });

    if (batchesToAdd.length > 0) {
      cache['batches'].push(...batchesToAdd);
      rebuildIndexesForTable('batches');
      saveLocal('batches');
      triggerSyncStateChange('batches', true);
    }
    if (stageRecordsToAdd.length > 0) {
      cache['stageRecords'].push(...stageRecordsToAdd);
      rebuildIndexesForTable('stageRecords');
      saveLocal('stageRecords');
      triggerSyncStateChange('stageRecords', true);
    }
    if (salesToAdd.length > 0) {
      cache['sales'].push(...salesToAdd);
      rebuildIndexesForTable('sales');
      saveLocal('sales');
      triggerSyncStateChange('sales', true);
    }

    if (db) {
      const allWrites = [];
      batchesToAdd.forEach(r => {
        const docData = sanitizeFirestoreDoc({ ...r });
        delete docData.id;
        allWrites.push({ collection: 'batches', id: r.id, data: docData });
      });
      stageRecordsToAdd.forEach(r => {
        const docData = sanitizeFirestoreDoc({ ...r });
        delete docData.id;
        allWrites.push({ collection: 'stageRecords', id: r.id, data: docData });
      });
      salesToAdd.forEach(r => {
        const docData = sanitizeFirestoreDoc({ ...r });
        delete docData.id;
        allWrites.push({ collection: 'sales', id: r.id, data: docData });
      });

      const chunkSize = 400;
      for (let i = 0; i < allWrites.length; i += chunkSize) {
        const chunk = allWrites.slice(i, i + chunkSize);
        const fBatch = db.batch();
        chunk.forEach(w => {
          const docRef = db.collection(w.collection).doc(w.id);
          fBatch.set(docRef, w.data);
        });
        await fBatch.commit().catch(err => {
          console.error('Firebase bulk stock reconciliation error:', err);
        });
      }
    }

    triggerSyncStateChange('batches', false);
    triggerSyncStateChange('stageRecords', false);
    triggerSyncStateChange('sales', false);

    triggerDataChange('batches');
    triggerDataChange('stageRecords');
    triggerDataChange('sales');

    return { added: batchesToAdd.length, deducted: salesToAdd.length };
  }

  // ── On-Demand Historical Report Fetching ────────────────────
  async function fetchHistoricalForReport(params = {}) {
    if (!db) return;
    const { from, to, jmref, reportKey } = params;

    const d60 = new Date();
    d60.setDate(d60.getDate() - 60);
    const cutoff60 = d60.toISOString().slice(0, 10);

    // If date range is older than cutoff60 or missing from memory, pull historical data on-demand
    const needsHistorical = (from && from < cutoff60) || (to && to < cutoff60) || jmref;

    try {
      const promises = [];
      const fetchedBatchIds = new Set();

      if (reportKey === 'audit-missing-batches' || reportKey === 'stock-audit') {
        if (typeof AuditSessions !== 'undefined' && typeof AuditSessions.fetchRemote === 'function') promises.push(AuditSessions.fetchRemote());
        if (typeof AuditRecords !== 'undefined' && typeof AuditRecords.fetchAll === 'function') promises.push(AuditRecords.fetchAll());
        if (typeof Batches !== 'undefined') {
          if (typeof Batches.fetchUnarchivedFromCloud === 'function') promises.push(Batches.fetchUnarchivedFromCloud());
          if (typeof Batches.fetchMissingBatchesFromCloud === 'function') promises.push(Batches.fetchMissingBatchesFromCloud());
          if (typeof Batches.fetchRejectedBatchesFromCloud === 'function') promises.push(Batches.fetchRejectedBatchesFromCloud());
        }
      }

      if (reportKey && reportKey.startsWith('rm-')) {
        if (typeof RawMaterials.fetchFromCloud === 'function') promises.push(RawMaterials.fetchFromCloud());
        if (typeof GrnRecords.fetchFromCloud === 'function') promises.push(GrnRecords.fetchFromCloud());
        if (typeof DeliveryChallans.fetchFromCloud === 'function') promises.push(DeliveryChallans.fetchFromCloud());
        if (typeof Batches !== 'undefined' && typeof Batches.fetchRejectedBatchesFromCloud === 'function') promises.push(Batches.fetchRejectedBatchesFromCloud());
        if (typeof syncMasterDataIfStale === 'function') promises.push(syncMasterDataIfStale());
      }

      // 1. Fetch Stage Records if date range is specified or for stage pending/aging reports
      if (from || to || ['pending-batches', 'aging', 'sub-pending', 'process-leakage', 'cryo-deflash-trim'].includes(reportKey)) {
        let qSr = db.collection('stageRecords');
        const effectiveFrom = (reportKey === 'process-leakage' || reportKey === 'cryo-deflash-trim')
          ? (from && from < cutoff60 ? from : cutoff60)
          : (from || (['pending-batches', 'aging', 'sub-pending'].includes(reportKey) ? cutoff60 : null));
        if (effectiveFrom) qSr = qSr.where('date', '>=', effectiveFrom);
        if (to && reportKey !== 'process-leakage') qSr = qSr.where('date', '<=', to);
        promises.push(
          qSr.get().then(snap => {
            const existingMap = idIndex.stageRecords || new Map();
            let changed = false;
            snap.forEach(doc => {
              if (!existingMap.has(doc.id)) {
                const data = { id: doc.id, ...doc.data() };
                cache.stageRecords.push(data);
                changed = true;
              }
              const d = doc.data();
              if (d.batchId) fetchedBatchIds.add(d.batchId);
            });
            if (changed) {
              rebuildIndexesForTable('stageRecords');
              saveLocal('stageRecords');
            }
          }).catch(err => console.warn('[DB] Historical stageRecords fetch error:', err))
        );

        // Fetch historical sales if sales report or general date range
        if (!reportKey || reportKey === 'sales' || reportKey === 'analytics') {
          let qSales = db.collection('sales');
          if (from) qSales = qSales.where('saleDate', '>=', from);
          if (to) qSales = qSales.where('saleDate', '<=', to);
          promises.push(
            qSales.get().then(snap => {
              const existingMap = idIndex.sales || new Map();
              let changed = false;
              snap.forEach(doc => {
                if (!existingMap.has(doc.id)) {
                  cache.sales.push({ id: doc.id, ...doc.data() });
                  changed = true;
                }
              });
              if (changed) {
                rebuildIndexesForTable('sales');
                saveLocal('sales');
              }
            }).catch(err => console.warn('[DB] Historical sales fetch error:', err))
          );
        }

        // Fetch historical lossTracker if loss or scrap report
        if (!reportKey || reportKey === 'qty-loss' || reportKey.includes('loss') || reportKey === 'daily-summary') {
          let qLt = db.collection('lossTracker');
          if (from) qLt = qLt.where('date', '>=', from);
          if (to) qLt = qLt.where('date', '<=', to);
          promises.push(
            qLt.get().then(snap => {
              const existingMap = idIndex.lossTracker || new Map();
              let changed = false;
              snap.forEach(doc => {
                if (!existingMap.has(doc.id)) {
                  cache.lossTracker.push({ id: doc.id, ...doc.data() });
                  changed = true;
                }
              });
              if (changed) {
                rebuildIndexesForTable('lossTracker');
                saveLocal('lossTracker');
              }
            }).catch(err => console.warn('[DB] Historical lossTracker fetch error:', err))
          );
        }

        // Fetch batches in production date range
        let qB = db.collection('batches');
        if (from) qB = qB.where('productionDate', '>=', from);
        if (to) qB = qB.where('productionDate', '<=', to);
        promises.push(
          qB.get().then(snap => {
            const existingMap = idIndex.batches || new Map();
            let changed = false;
            snap.forEach(doc => {
              if (!existingMap.has(doc.id)) {
                cache.batches.push({ id: doc.id, ...doc.data() });
                changed = true;
              }
            });
            if (changed) {
              rebuildIndexesForTable('batches');
              saveLocal('batches');
            }
          }).catch(err => console.warn('[DB] Historical batches fetch error:', err))
        );
      }

      // 2. If JMREF is filtered, also query batches by JMREF
      if (jmref) {
        const cleanJm = jmref.trim();
        promises.push(
          db.collection('batches').where('jmrefNo', '==', cleanJm).limit(100).get().then(snap => {
            const existingMap = idIndex.batches || new Map();
            let changed = false;
            snap.forEach(doc => {
              if (!existingMap.has(doc.id)) {
                cache.batches.push({ id: doc.id, ...doc.data() });
                changed = true;
              }
              fetchedBatchIds.add(doc.id);
            });
            if (changed) {
              rebuildIndexesForTable('batches');
              saveLocal('batches');
            }
          }).catch(err => console.warn('[DB] JMREF batches fetch error:', err))
        );
      }

      await Promise.all(promises);

      // 3. Whenever reports are pulled, pull required batches also for all referenced stage records
      const missingBatchIds = [...fetchedBatchIds].filter(id => id && !idIndex.batches?.has(id));
      if (reportKey === 'audit-missing-batches' && Array.isArray(cache.auditSessions)) {
        const snapIds = new Set(missingBatchIds);
        for (const sess of cache.auditSessions) {
          if (!sess) continue;
          if (typeof sess.snapshotMissingCompact === 'string' && sess.snapshotMissingCompact.trim()) {
            try {
              const arr = JSON.parse(sess.snapshotMissingCompact);
              if (Array.isArray(arr)) arr.forEach(r => { if (Array.isArray(r) && r[0] && !idIndex.batches?.has(r[0])) snapIds.add(r[0]); });
            } catch (e) {}
          }
          if (typeof sess.snapshotMissingIdsCompact === 'string' && sess.snapshotMissingIdsCompact.trim()) {
            try {
              const arr = JSON.parse(sess.snapshotMissingIdsCompact);
              if (Array.isArray(arr)) arr.forEach(id => { if (id && !idIndex.batches?.has(id)) snapIds.add(id); });
            } catch (e) {}
          }
        }
        missingBatchIds.length = 0;
        missingBatchIds.push(...snapIds);
      }
      if (missingBatchIds.length > 0 && typeof Batches.fetchByIds === 'function') {
        await Batches.fetchByIds(missingBatchIds);
      }

      // 4. For process leakage, ensure any completed batches have their full lifecycle stage records
      if (reportKey === 'process-leakage' && db) {
        const compBatches = cache.batches.filter(b => (b.status === 'completed' || b.currentStage === 'store') && !String(b.batchNo || '').toUpperCase().includes('STK-ADJ') && !String(b.batchNo || '').toUpperCase().includes('STK_ADJ'));
        // Find completed batches whose stage trails are incomplete (missing finishing records)
        const missingStageBatches = compBatches.filter(b => {
          if (!b || !b.id) return false;
          const recs = stageRecordsByBatchIndex.get(b.id);
          if (!recs || recs.length < 3) return true;
          const hasFinishing = recs.some(r => r.stage === 'visual' || r.movedTo === 'visual' || r.movedFrom === 'visual' || r.stage === 'trimming' || r.inspectorName);
          return !hasFinishing;
        }).slice(0, 150);

        const missingBatchIds = [...new Set(missingStageBatches.map(b => b.id).filter(Boolean))];
        const missingBatchNos = [...new Set(missingStageBatches.map(b => b.batchNo).filter(Boolean))];

        // Also include parentBatchId and parentBatchNo if set on batches
        missingStageBatches.forEach(b => {
          if (b.parentBatchId) missingBatchIds.push(b.parentBatchId);
          if (b.parentBatchNo) missingBatchNos.push(b.parentBatchNo);
        });

        const srPromises = [];

        // Fetch by batchId chunks
        for (let i = 0; i < missingBatchIds.length; i += 30) {
          const chunk = missingBatchIds.slice(i, i + 30);
          srPromises.push(
            db.collection('stageRecords').where('batchId', 'in', chunk).get().then(snap => {
              const existingMap = idIndex.stageRecords || new Map();
              let chg = false;
              snap.forEach(doc => {
                if (!existingMap.has(doc.id)) {
                  cache.stageRecords.push({ id: doc.id, ...doc.data() });
                  chg = true;
                }
              });
              if (chg) {
                rebuildIndexesForTable('stageRecords');
                saveLocal('stageRecords');
              }
            }).catch(e => console.warn('[DB] process-leakage stageRecords chunk fetch error:', e))
          );
        }

        // Fetch by batchNo chunks
        for (let i = 0; i < missingBatchNos.length; i += 30) {
          const chunk = missingBatchNos.slice(i, i + 30);
          srPromises.push(
            db.collection('stageRecords').where('batchNo', 'in', chunk).get().then(snap => {
              const existingMap = idIndex.stageRecords || new Map();
              let chg = false;
              snap.forEach(doc => {
                if (!existingMap.has(doc.id)) {
                  cache.stageRecords.push({ id: doc.id, ...doc.data() });
                  chg = true;
                }
              });
              if (chg) {
                rebuildIndexesForTable('stageRecords');
                saveLocal('stageRecords');
              }
            }).catch(e => console.warn('[DB] process-leakage stageRecords batchNo chunk error:', e))
          );
        }

        if (srPromises.length > 0) {
          await Promise.all(srPromises);
        }
      }
    } catch (err) {
      console.warn('[DB] fetchHistoricalForReport error:', err);
    }
  }

  return {
    initLocal, init, reconnect, ping: pingCloud, isConnected: () => _connectionHealthy, isOnline, assertOnline, onSyncStateChange, onDataChange, genId, seedDefaults, clearTable,
    insertAsync, updateAsync, removeAsync, commitBatchAsync, syncBatchesDeltaAsync, getLastLocalCommitAt: () => _lastLocalCommitAt, fetchHistoricalForReport, ensureModuleLoaded, refreshMasterData, notifyMasterSync,
    Users, Master, Subcontractors, Vendors, Operators, Inspectors,
    Batches, StageRecords, LossTracker, RejectionTracker,
    RecheckTracker, StockUploads, Sales, StoreInventory,
    ProductionRecords, MonthlyPlans, ProductionSchedules,
    Moulds, MouldMovements, MouldMaintenance, Tasks, AuditSessions, AuditRecords, DeliveryChallans, GrnRecords, RawMaterials, PrintHistory, AuditLogs, exportBackupJSON, importBackupJSON, restoreToOnlineDB, reconcileStockBulk,
    isTestEntity,
    raw: { getAll, setAll, insert, update, remove, insertAsync, updateAsync, removeAsync, findById, findWhere, isTestEntity }
  };
})();

if (typeof window !== 'undefined') window.DB = DB;
if (typeof globalThis !== 'undefined') globalThis.DB = DB;
if (typeof module !== 'undefined' && module.exports) module.exports = DB;
