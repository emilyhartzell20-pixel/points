'use strict';
// Removing a client: hidden and switched off (restorable), or deleted for good after confirming the name.
const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded, startServer, client } = require('./helpers');
const { DEMO_STAFF } = require('../src/seed');
const { createApp } = require('../src/server');
const ingest = require('../src/ingest');

test('remove → hidden, access off, signed out, no syncing; restore brings it back', async (t) => {
  const s = await seeded({ sync: false });
  s.db.prepare('UPDATE clients SET portal_enabled = 1').run();
  const srv = await startServer(createApp({ db: s.db, adapters: {} }));
  t.after(srv.close);
  const staff = client(srv.base); await staff.login(DEMO_STAFF.email, DEMO_STAFF.password);
  const dana = client(srv.base); await dana.login('dana@harborpoint.example', 'demo-client');
  assert.equal((await dana.post(`/api/staff/clients/${s.hp}/archive`, {})).status, 403, 'clients cannot remove clients');

  assert.equal((await staff.post(`/api/staff/clients/${s.hp}/archive`, {})).status, 200);
  const list = JSON.parse((await staff.get('/api/staff/clients')).text);
  assert.ok(!list.some((c) => c.id === s.hp), 'gone from the client picker');
  assert.ok(JSON.parse((await staff.get('/api/staff/clients-admin')).text).find((c) => c.id === s.hp).archived_at, 'listed as removed in Admin');
  assert.equal((await dana.get('/api/client/dashboard')).status, 401, 'signed out');
  assert.equal((await client(srv.base).post('/api/login', { email: 'dana@harborpoint.example', password: 'demo-client' })).status, 403, 'cannot sign back in');
  const calls = [];
  await ingest.mirrorAll(s.db, { mode: 'live', fetchTasks: async ({ mappings }) => { calls.push(mappings); return []; } }, { error() {} });
  assert.ok(!s.db.prepare("SELECT 1 FROM sync_runs WHERE client_id = ? AND source = 'clickup'").get(s.hp), 'no ClickUp sync for a removed client');

  assert.equal((await staff.post(`/api/staff/clients/${s.hp}/restore`, {})).status, 200);
  assert.ok(JSON.parse((await staff.get('/api/staff/clients')).text).some((c) => c.id === s.hp));
  assert.ok(s.db.prepare('SELECT COUNT(*) n FROM work_items WHERE client_id = ?').get(s.hp).n > 0, 'nothing was lost');
});

test('delete permanently: only after removing, only with the name typed, and only that client', async (t) => {
  const s = await seeded({ sync: false });
  const srv = await startServer(createApp({ db: s.db, adapters: {} }));
  t.after(srv.close);
  const staff = client(srv.base); await staff.login(DEMO_STAFF.email, DEMO_STAFF.password);
  const name = s.db.prepare('SELECT name FROM clients WHERE id = ?').get(s.hp).name;
  const other = s.db.prepare('SELECT COUNT(*) n FROM work_items WHERE client_id = ?').get(s.bb).n;
  assert.equal((await staff.post(`/api/staff/clients/${s.hp}/delete`, { confirmName: name })).status, 409, 'must be removed first');
  await staff.post(`/api/staff/clients/${s.hp}/archive`, {});
  assert.equal((await staff.post(`/api/staff/clients/${s.hp}/delete`, { confirmName: 'nope' })).status, 400);
  const r = await staff.post(`/api/staff/clients/${s.hp}/delete`, { confirmName: name.toUpperCase() });
  assert.equal(r.status, 200, r.text);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM clients WHERE id = ?').get(s.hp).n, 0);
  for (const tbl of ['work_items', 'ledger_events', 'users', 'contracts', 'suggestions', 'source_records', 'source_mappings']) {
    assert.equal(s.db.prepare(`SELECT COUNT(*) n FROM ${tbl} WHERE client_id = ?`).get(s.hp).n, 0, tbl);
  }
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM work_items WHERE client_id = ?').get(s.bb).n, other, 'other clients untouched');
  assert.ok(s.db.prepare("SELECT 1 FROM audit_log WHERE action = 'client.delete' AND client_id = ?").get(s.hp), 'the deletion is recorded');
});
