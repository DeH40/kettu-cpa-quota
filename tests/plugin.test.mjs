import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginSource = fs.readFileSync(path.join(root, 'sh.kettu', 'main.js'), 'utf8');

function loadPlugin({ settings = {}, fetchImpl } = {}) {
  let handler = null;
  const requests = [];
  const kettu = {
    on(event, fn) {
      if (event === 'quota.read') handler = fn;
    },
    async call(name, ...args) {
      if (name === 'settings.get' || name === 'settings.secret') return settings[args[0]] ?? null;
      if (name === 'network.fetch') {
        requests.push({ url: args[0], init: args[1] });
        return fetchImpl ? fetchImpl(args[0], args[1]) : { status: 200, body: '{"files":[]}' };
      }
      throw new Error(`unexpected kettu call: ${name}`);
    },
  };
  vm.runInNewContext(pluginSource, { kettu, console });
  assert.ok(handler, 'quota.read handler must be registered');
  return { handler, requests };
}

const NOW = Date.parse('2026-12-31T08:00:00Z');
const nowSec = Math.floor(NOW / 1000);

function codexFile({ id, label, disabled = false, primary, secondary, plan = 'team', observedAt = '2026-12-31T07:55:00Z' }) {
  const signals = {};
  if (primary) {
    signals['X-Codex-Primary-Used-Percent'] = String(primary.used);
    signals['X-Codex-Primary-Window-Minutes'] = String(primary.minutes ?? 300);
    signals['X-Codex-Primary-Reset-At'] = String(primary.resetAt);
  }
  if (secondary) {
    signals['X-Codex-Secondary-Used-Percent'] = String(secondary.used);
    signals['X-Codex-Secondary-Window-Minutes'] = String(secondary.minutes ?? 10080);
    signals['X-Codex-Secondary-Reset-At'] = String(secondary.resetAt);
  }
  signals['X-Codex-Plan-Type'] = plan;
  return {
    provider: 'codex',
    auth_index: id,
    label,
    disabled,
    quota: { observed_at: observedAt, signals },
  };
}

test('builds one card per enabled Codex account with primary and weekly windows', async () => {
  const files = [
    codexFile({ id: 'aaa', label: 'zoe@example.com', primary: { used: 43, resetAt: nowSec + 3600 }, secondary: { used: 22, resetAt: nowSec + 86400 } }),
    codexFile({ id: 'bbb', label: 'amy@example.com', plan: 'plus', primary: { used: 95, resetAt: nowSec + 600 }, secondary: { used: 100, resetAt: nowSec + 3600 } }),
    codexFile({ id: 'ccc', label: 'off@example.com', disabled: true, primary: { used: 1, resetAt: nowSec + 600 } }),
    { provider: 'antigravity', auth_index: 'ddd', label: 'gem@example.com', disabled: false, quota: { signals: {} } },
  ];
  const { handler, requests } = loadPlugin({
    settings: { base_url: 'https://cpa.example.com/', admin_key: 'test-admin-key', include_disabled: false },
    fetchImpl: async () => ({ status: 200, headers: {}, body: JSON.stringify({ files }) }),
  });
  const out = JSON.parse(JSON.stringify(await handler({ now: NOW })));
  assert.equal(out.version, 1);
  assert.equal(out.nextRefreshSeconds, 60);
  assert.equal(out.cards.length, 2);
  assert.deepEqual(out.cards.map((card) => card.id), ['codex-bbb', 'codex-aaa']);

  const [amy, zoe] = out.cards;
  assert.equal(zoe.title, 'Codex · zoe@example.com');
  assert.equal(zoe.tier, 'team');
  assert.equal(zoe.state, 'ready');
  assert.deepEqual(zoe.limits[0], { window: 'primary', label: '5 小时', usedPercent: 43, state: 'ok', observedAt: Date.parse('2026-12-31T07:55:00Z'), resetsAt: (nowSec + 3600) * 1000 });
  assert.deepEqual(zoe.limits[1], { window: 'secondary', label: '每周', usedPercent: 22, state: 'ok', observedAt: Date.parse('2026-12-31T07:55:00Z'), resetsAt: (nowSec + 86400) * 1000 });
  assert.equal(amy.limits[0].state, 'warning');
  assert.equal(amy.limits[0].usedPercent, 95);
  assert.equal(amy.limits[1].state, 'reached');
  assert.equal(amy.limits[1].usedPercent, 100);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://cpa.example.com/v0/management/auth-files');
  assert.equal(requests[0].init.method, 'GET');
  assert.equal(requests[0].init.headers.authorization, 'Bearer test-admin-key');
});

test('marks windows whose reset time has passed as stale and hides the old percentage', async () => {
  const files = [
    codexFile({ id: 'aaa', label: 'stale@example.com', primary: { used: 100, resetAt: nowSec - 60 }, secondary: { used: 46, resetAt: nowSec + 86400 } }),
  ];
  const { handler } = loadPlugin({
    settings: { base_url: 'https://cpa.example.com', admin_key: 'k' },
    fetchImpl: async () => ({ status: 200, body: JSON.stringify({ files }) }),
  });
  const out = JSON.parse(JSON.stringify(await handler({ now: NOW })));
  assert.equal(out.cards.length, 1);
  const card = out.cards[0];
  assert.equal(card.state, 'stale');
  assert.equal(card.limits[0].usedPercent, null);
  assert.equal(card.limits[0].resetsAt, undefined);
  assert.equal(card.limits[1].usedPercent, 46);
  assert.equal(card.limits[1].state, 'ok');
});

test('include_disabled shows disabled Codex accounts', async () => {
  const files = [
    codexFile({ id: 'off', label: 'off@example.com', disabled: true, primary: { used: 10, resetAt: nowSec + 600 } }),
  ];
  const { handler } = loadPlugin({
    settings: { base_url: 'https://cpa.example.com', admin_key: 'k', include_disabled: true },
    fetchImpl: async () => ({ status: 200, body: JSON.stringify({ files }) }),
  });
  const out = JSON.parse(JSON.stringify(await handler({ now: NOW })));
  assert.equal(out.cards.length, 1);
  assert.equal(out.cards[0].id, 'codex-off');
});

test('requires CPA address and admin key in settings', async () => {
  const a = loadPlugin({ settings: { base_url: '', admin_key: 'k' } });
  await assert.rejects(() => a.handler({ now: NOW }), /CPA 地址/);
  const b = loadPlugin({ settings: { base_url: 'https://cpa.example.com', admin_key: '' } });
  await assert.rejects(() => b.handler({ now: NOW }), /管理员密钥/);
});

test('explains HTTP failures without leaking the admin key', async () => {
  const unauthorized = loadPlugin({
    settings: { base_url: 'https://cpa.example.com', admin_key: 'super-secret-key' },
    fetchImpl: async () => ({ status: 401, body: '{"error":"invalid_admin_key"}' }),
  });
  await assert.rejects(() => unauthorized.handler({ now: NOW }), (error) => {
    assert.match(error.message, /401/);
    assert.doesNotMatch(error.message, /super-secret-key/);
    return true;
  });
  const forbidden = loadPlugin({
    settings: { base_url: 'https://cpa.example.com', admin_key: 'k' },
    fetchImpl: async () => ({ status: 403, body: '{"error":"IP banned"}' }),
  });
  await assert.rejects(() => forbidden.handler({ now: NOW }), /403/);
  const html = loadPlugin({
    settings: { base_url: 'https://cpa.example.com', admin_key: 'k' },
    fetchImpl: async () => ({ status: 200, body: '<html>not json</html>' }),
  });
  await assert.rejects(() => html.handler({ now: NOW }), /不是 JSON/);
});

test('ignores duplicate card ids and caps the result at 64 cards', async () => {
  const files = [];
  for (let i = 0; i < 70; i += 1) {
    files.push(codexFile({ id: `acc-${i}`, label: `user${i}@example.com`, primary: { used: 0, resetAt: nowSec + 600 } }));
  }
  files.push(codexFile({ id: 'acc-0', label: 'duplicate@example.com', primary: { used: 0, resetAt: nowSec + 600 } }));
  const { handler } = loadPlugin({
    settings: { base_url: 'https://cpa.example.com', admin_key: 'k' },
    fetchImpl: async () => ({ status: 200, body: JSON.stringify({ files }) }),
  });
  const out = JSON.parse(JSON.stringify(await handler({ now: NOW })));
  assert.equal(out.cards.length, 64);
  assert.equal(new Set(out.cards.map((card) => card.id)).size, 64);
});
