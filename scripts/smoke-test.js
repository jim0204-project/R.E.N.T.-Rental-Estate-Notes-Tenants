// Isolated API smoke test. It never opens the user's apartment.db.
const fs = require('fs');
const path = require('path');
const os = require('os');
const XLSX = require('xlsx');

const tempBase = path.join(os.tmpdir(), `suite-quest-smoke-${process.pid}`);
const tempDb = `${tempBase}.db`;
const port = 18999 + (process.pid % 1000);
const base = `http://127.0.0.1:${port}`;
let child;
let auth = {};
const { startTarget, authHeaders, stopTarget, healthAttempts } = require('./test-target');

async function waitForHealth() {
  for (let i = 0; i < healthAttempts; i += 1) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return response.json();
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('server did not become healthy');
}
async function request(url, options = {}) {
  const response = await fetch(base + url, { ...options, headers: { 'Content-Type': 'application/json', ...auth, ...(options.headers || {}) }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`${options.method || 'GET'} ${url} [${response.status}]: ${data.error || 'request failed'}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}
async function expectFailure(url, options, status) {
  try { await request(url, options); throw new Error(`expected failure for ${url}`); } catch (error) {
    if (error.status !== status) throw error;
    return error;
  }
}
async function main() {
  for (const file of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  child = startTarget({ port, tempDb });
  await waitForHealth();
  auth = await authHeaders(base);
  const property = await request('/api/properties', { method: 'POST', body: { name: 'Smoke Tower', electricity_rate: 5 } });
  const room = await request('/api/rooms', { method: 'POST', body: { property_id: property.id, name: 'S-01', rent: 12000 } });
  const reservation = await request('/api/reservations', { method: 'POST', body: { property_id: property.id, room_id: room.id, name: '測試房客', phone: '0900000000', reserved_date: '2026-08-09', expected_move_in_date: '2026-08-10', deposit_amount: 12000 } });
  await request(`/api/reservations/${reservation.id}/convert`, { method: 'POST', body: { start_date: '2026-08-10', end_date: '2027-08-09', monthly_rent: 12000, deposit_amount: 12000, first_rent_amount: 12000 } });
  const leases = await request('/api/leases?status=active');
  if (leases.length !== 1) throw new Error('active lease was not created');
  await request(`/api/tenants/${leases[0].tenant_id}`, { method: 'PUT', body: { birth_date: '1990-01-02', national_id: 'A123456789', household_address: 'Smoke 戶籍地址', social_account_id: 'smoke-social', emergency_contact_name: '緊急聯絡人', emergency_contact_relation: '家人', emergency_contact_phone: '0911111111', guarantor_name: 'Smoke 保證人', guarantor_phone: '0922222222' } });
  const managementRooms = await request(`/api/rooms-management?ym=2026-07&property_id=${property.id}`);
  if (managementRooms.length !== 1 || managementRooms[0].management_status !== 'occupied' || managementRooms[0].current_tenant_id !== leases[0].tenant_id || managementRooms[0].tenant_detail.birth_date !== '1990-01-02' || managementRooms[0].tenant_detail.national_id !== 'A123456789' || managementRooms[0].tenant_detail.household_address !== 'Smoke 戶籍地址' || managementRooms[0].tenant_detail.guarantor_name !== 'Smoke 保證人') throw new Error('room management detail contract is invalid');
  const currentTenants = await request('/api/tenants');
  const currentTenant = currentTenants.find(t => t.id === leases[0].tenant_id);
  if (!currentTenant || currentTenant.tenant_status !== 'current' || currentTenant.birth_date !== '1990-01-02' || currentTenant.national_id !== 'A123456789' || currentTenant.guarantor_phone !== '0922222222') throw new Error('tenant profile synchronization contract is invalid');
  const currentLeases = await request('/api/leases?current=1');
  if (currentLeases.length !== 1 || currentLeases[0].tenant_national_id !== 'A123456789' || currentLeases[0].tenant_guarantor_name !== 'Smoke 保證人') throw new Error('current lease profile contract is invalid');
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Smoke Tower 2026 5-6月'], [], ['房號', '上期度數', '本期度數', '使用度數', '金額', '備註'], ['S-01', 100, 120, 20, 100, 'XLSX smoke']]);
  XLSX.utils.book_append_sheet(workbook, sheet, '電費表');
  const xlsxBase64 = XLSX.write(workbook, { bookType: 'xlsx', type: 'base64' });
  const preview = await request('/api/electricity/import/preview', { method: 'POST', body: { filename: 'smoke.xlsx', file_base64: xlsxBase64, property_id: property.id, period_start_ym: '2026-05', period_end_ym: '2026-06', billing_ym: '2026-07', unit_price: 5 } });
  if (preview.summary.validRows !== 1 || preview.rows[0].status !== 'valid') throw new Error('electricity import preview is invalid');
  const committed = await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: preview.batchId } });
  if (committed.summary.importedRows !== 1) throw new Error('electricity import commit did not insert');
  const billingWithImportedElectricity = (await request(`/api/billing?ym=2026-07&property_id=${property.id}`)).rows[0];
  // 租約 2026-08-10 起租：7 月這一期還是空房，只留度數、不收費（9 月那一期房客已經入住，下面會檢查有照收）。
  if (Number(billingWithImportedElectricity.curr_reading) !== 120 || Number(billingWithImportedElectricity.due_amount) !== 0 || Number(billingWithImportedElectricity.rent) !== 0) throw new Error('import did not sync monthly billing');
  const duplicatePreview = await request('/api/electricity/import/preview', { method: 'POST', body: { filename: 'smoke-duplicate.xlsx', file_base64: xlsxBase64, property_id: property.id, mode: 'latest', unit_price: 5 } });
  if (duplicatePreview.summary.updateRows !== 1 || duplicatePreview.rows[0].status !== 'duplicate_update') throw new Error('duplicate import was not detected as update');
  await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: duplicatePreview.batchId } });
  // 工作表沒寫期間：用畫面上選的期間與收款月份；三個都沒選就回報無法解析。
  const undatedWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(undatedWorkbook, XLSX.utils.aoa_to_sheet([['房號', '上期度數', '本期度數'], ['S-01', 10, 30]]), '抄表');
  const undatedBody = { filename: 'undated.xlsx', file_base64: XLSX.write(undatedWorkbook, { bookType: 'xlsx', type: 'base64' }), property_id: property.id, unit_price: 5 };
  const undated = await request('/api/electricity/import/preview', { method: 'POST', body: { ...undatedBody, period_start_ym: '2025-01', period_end_ym: '2025-02', billing_ym: '2025-04' } });
  if (undated.periodStartYm !== '2025-01' || undated.periodEndYm !== '2025-02' || undated.billingYm !== '2025-04' || undated.rows[0].usageKwh !== 20) throw new Error('hand-picked import period is ignored');
  const unreadable = await request('/api/electricity/import/preview', { method: 'POST', body: undatedBody }).catch(error => error);
  if (!(unreadable instanceof Error)) throw new Error('a sheet without any period should be refused');
  await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: undated.batchId, duplicate_action: 'cancel' } });
  const incrementalWorkbook = XLSX.utils.book_new();
  const incrementalHeaders = ['room_number', 'previous_reading', 'current_reading', 'usage', 'amount', 'note'];
  const addIncrementalSheet = (name, title, previous, current, amount) => {
    XLSX.utils.book_append_sheet(incrementalWorkbook, XLSX.utils.aoa_to_sheet([[title], [], incrementalHeaders, ['S-01', previous, current, current - previous, amount, 'incremental smoke']]), name);
  };
  addIncrementalSheet('114 1-2', 'Smoke Tower 114 1-2 (3月繳納電費)', 50, 60, 50);
  addIncrementalSheet('115 5-6', 'Smoke Tower 115 5-6 (7月繳納電費)', 80, 100, 100);
  addIncrementalSheet('115 7-8', 'Smoke Tower 115 7-8 (9月繳納電費)', 100, 120, 100);
  const incrementalBase64 = XLSX.write(incrementalWorkbook, { bookType: 'xlsx', type: 'base64' });
  const incrementalBody = { filename: 'smoke-fixed.xlsx', file_base64: incrementalBase64, property_id: property.id, mode: 'latest_unimported', unit_price: 5 };
  const incrementalPreview = await request('/api/electricity/import/preview', { method: 'POST', body: incrementalBody });
  if (incrementalPreview.sheets.length !== 3 || incrementalPreview.selectedSheet.sheetName !== '115 7-8' || incrementalPreview.periodStartYm !== '2026-07' || incrementalPreview.billingYm !== '2026-09') throw new Error('multi-sheet incremental preview is invalid');
  const incrementalCommit = await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: incrementalPreview.batchId, duplicate_action: 'overwrite' } });
  if (incrementalCommit.summary.importedRows !== 1) throw new Error('multi-sheet incremental commit did not insert');
  const septemberBilling = (await request(`/api/billing?ym=2026-09&property_id=${property.id}`)).rows[0];
  if (Number(septemberBilling.electricity_fee) !== 100 || Number(septemberBilling.rent) !== 12000 || Number(septemberBilling.due_amount) !== 12100) throw new Error('incremental billing sync is invalid');
  const nextPreview = await request('/api/electricity/import/preview', { method: 'POST', body: incrementalBody });
  if (nextPreview.selectedSheet.sheetName !== '115 5-6' || nextPreview.billingYm !== '2026-07') throw new Error('latest unimported selection is invalid');
  await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: nextPreview.batchId, duplicate_action: 'overwrite' } });
  const oldestPreview = await request('/api/electricity/import/preview', { method: 'POST', body: incrementalBody });
  if (oldestPreview.selectedSheet.sheetName !== '114 1-2' || oldestPreview.billingYm !== '2025-03') throw new Error('remaining sheet selection is invalid');
  await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: oldestPreview.batchId, duplicate_action: 'overwrite' } });
  const allImportedPreview = await request('/api/electricity/import/preview', { method: 'POST', body: incrementalBody });
  if (!allImportedPreview.noNewSheet || allImportedPreview.batchId !== null) throw new Error('all imported sheets were not detected');
  const manualDuplicatePreview = await request('/api/electricity/import/preview', { method: 'POST', body: { ...incrementalBody, mode: 'manual', sheet_name: '115 5-6' } });
  if (!manualDuplicatePreview.duplicate || manualDuplicatePreview.summary.updateRows !== 1) throw new Error('sheet duplicate warning is invalid');
  const skipped = await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: manualDuplicatePreview.batchId, duplicate_action: 'skip' } });
  if (skipped.summary.skippedRows !== 1 || skipped.summary.updatedRows !== 0) throw new Error('duplicate skip policy is invalid');
  const importHistory = await request(`/api/electricity/import/batches?property_id=${property.id}`);
  if (importHistory.filter(batch => batch.status === 'committed').length < 4) throw new Error('incremental import history is incomplete');
  const historyBatch = importHistory.find(batch => batch.status === 'committed' && batch.sheet_name === '115 5-6');
  const historyDetail = await request(`/api/electricity/import/batches/${historyBatch.id}`);
  if (!historyDetail.rows.length || historyDetail.batch.sheet_name !== '115 5-6') throw new Error('import history detail is invalid');
  const reimportPreview = await request(`/api/electricity/import/batches/${historyBatch.id}/reimport-preview`, { method: 'POST', body: {} });
  if (!reimportPreview.batchId || !reimportPreview.duplicate) throw new Error('reimport preview is invalid');
  const cancelledReimport = await request('/api/electricity/import/commit', { method: 'POST', body: { batch_id: reimportPreview.batchId, duplicate_action: 'cancel' } });
  if (!cancelledReimport.cancelled) throw new Error('reimport cancellation is invalid');
  const oldRoute = await fetch(`${base}/reservations`, { redirect: 'manual' });
  if (oldRoute.status !== 302 || oldRoute.headers.get('location') !== '/rooms') throw new Error('legacy reservation route did not redirect');
  const bill = (await request(`/api/billing?ym=2026-08&property_id=${property.id}`)).rows[0];
  await request(`/api/billing/${bill.id}/payments`, { method: 'POST', body: { amount: 5000, payment_date: '2026-08-10', method: 'transfer' } });
  await expectFailure('/api/leases', { method: 'POST', body: { room_id: room.id, name: '重複租約', phone: '0900000001', start_date: '2026-08-11', end_date: '2027-08-10', monthly_rent: 12000 } }, 409);
  await expectFailure(`/api/billing/${bill.id}`, { method: 'PUT', body: { prev_reading: 100, curr_reading: 90 } }, 400);
  const blockedTenantDelete = await expectFailure(`/api/tenants/${leases[0].tenant_id}`, { method: 'DELETE' }, 409);
  if (!Array.isArray(blockedTenantDelete.data?.blockers) || !blockedTenantDelete.data.blockers.some(blocker => blocker.includes('租約') || blocker.includes('房間') || blocker.includes('報帳') || blocker.includes('收款'))) throw new Error('tenant delete guard did not expose blockers');
  const moveOut = await request('/api/move-outs', { method: 'POST', body: { lease_id: leases[0].id, move_out_date: '2026-08-20', unpaid_rent: 1000, repair_deduction: 500 } });
  await request(`/api/move-outs/${moveOut.id}/settle`, { method: 'POST' });
  const historicalTenants = await request('/api/tenants');
  const historicalTenant = historicalTenants.find(t => t.id === leases[0].tenant_id);
  if (!historicalTenant || historicalTenant.tenant_status !== 'historical' || historicalTenant.current_lease_id !== null) throw new Error('historical tenant contract is invalid');
  const blockedLeaseDelete = await expectFailure(`/api/leases/${leases[0].id}`, { method: 'DELETE' }, 409);
  if (!Array.isArray(blockedLeaseDelete.data?.blockers) || !blockedLeaseDelete.data.blockers.some(blocker => blocker.includes('報帳') || blocker.includes('收款') || blocker.includes('退租') || blocker.includes('押金'))) throw new Error('lease delete guard did not expose blockers');
  const archivedLease = await request(`/api/leases/${leases[0].id}/archive`, { method: 'POST', body: { reason: 'smoke 測試租約封存' } });
  if (!archivedLease.archived) throw new Error('historical lease archive failed');
  const archivedLeases = await request('/api/leases?view=archived');
  if (!archivedLeases.some(lease => lease.id === leases[0].id)) throw new Error('archived lease list did not refresh');
  await request(`/api/leases/${leases[0].id}/archive`, { method: 'POST', body: { archived: false } });
  const archivedTenant = await request(`/api/tenants/${leases[0].tenant_id}/archive`, { method: 'POST', body: { reason: 'smoke 測試房客封存' } });
  if (!archivedTenant.archived) throw new Error('historical tenant archive failed');
  if ((await request('/api/tenants')).some(tenant => tenant.id === leases[0].tenant_id)) throw new Error('archived tenant was not hidden from default list');
  if (!(await request('/api/tenants?view=archived')).some(tenant => tenant.id === leases[0].tenant_id)) throw new Error('archived tenant list did not refresh');
  await request(`/api/tenants/${leases[0].tenant_id}/archive`, { method: 'POST', body: { archived: false } });
  const orphanRoom = await request('/api/rooms', { method: 'POST', body: { property_id: property.id, name: 'S-DELETE', rent: 8000 } });
  const orphanLease = await request('/api/leases', { method: 'POST', body: { room_id: orphanRoom.id, name: '9', phone: '8', start_date: '2026-08-10', end_date: '2026-09-09', monthly_rent: 8000, deposit_amount: 0, first_rent_amount: 0 } });
  await request(`/api/leases/${orphanLease.id}/end`, { method: 'POST' });
  const deletedLease = await request(`/api/leases/${orphanLease.id}`, { method: 'DELETE' });
  if (!deletedLease.deleted || (await request('/api/leases?view=all')).some(lease => lease.id === orphanLease.id)) throw new Error('isolated test lease was not deleted');
  const orphanTenant = await request(`/api/tenants/${orphanLease.tenant_id}`);
  const deletedTenant = await request(`/api/tenants/${orphanTenant.id}`, { method: 'DELETE' });
  if (!deletedTenant.deleted || (await request('/api/tenants?view=all')).some(tenant => tenant.id === orphanTenant.id)) throw new Error('isolated test tenant was not deleted');
  await expectFailure(`/api/move-outs/${moveOut.id}/settle`, { method: 'POST' }, 409);
  const tasks = await request('/api/work-orders?status=open&type=cleaning');
  if (!tasks.length) throw new Error('move-out did not create a cleaning work order');
  await request(`/api/work-orders/${tasks[0].id}`, { method: 'PUT', body: { status: 'completed' } });
  const report = await request(`/api/reports?type=account_items&ym=2026-08&property_id=${property.id}`);
  if (!Array.isArray(report.rows)) throw new Error('report response is invalid');
  console.log('smoke ok: migration, tenant detail, room management, xlsx electricity import, billing sync, reservation, lease, payment, move-out, work orders, report');
}
main().catch(error => { console.error(`smoke failed: ${error.message}`); process.exitCode = 1; }).finally(() => {
  stopTarget(child);
  setTimeout(() => { for (const file of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) if (fs.existsSync(file)) fs.rmSync(file, { force: true }); }, 200);
});
