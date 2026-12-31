// CPA Quota — Kettu quota source plugin for CLIProxyAPI (CPA).
// Reads GET <base_url>/v0/management/auth-files with the CPAMP admin key and turns
// every Codex account's quota.signals into one Kettu quota card (5h + weekly).

const SOURCE_LIMIT = 64;
const PRIMARY_WINDOW_MINUTES = 300;
const WEEKLY_WINDOW_MINUTES = 10080;

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

function windowLabel(minutes, fallback) {
  if (minutes === PRIMARY_WINDOW_MINUTES) return '5 小时';
  if (minutes === WEEKLY_WINDOW_MINUTES) return '每周';
  if (Number.isFinite(minutes) && minutes > 0) {
    if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
    if (minutes % 60 === 0) return `${minutes / 60} 小时`;
    return `${minutes} 分钟`;
  }
  return fallback;
}

function planState(usedPercent) {
  if (usedPercent >= 100) return 'reached';
  if (usedPercent >= 90) return 'warning';
  return 'ok';
}

// Build one Kettu limit entry from one Codex window (primary or secondary).
function buildLimit(signals, prefix, fallbackLabel, observedAt, now) {
  const usedRaw = toNumber(signals[`X-Codex-${prefix}-Used-Percent`]);
  if (usedRaw === null) return null;
  const usedPercent = Math.min(100, Math.max(0, usedRaw));
  const minutes = toNumber(signals[`X-Codex-${prefix}-Window-Minutes`]);
  const resetSeconds = toNumber(signals[`X-Codex-${prefix}-Reset-At`]);
  const resetsAt = resetSeconds !== null && resetSeconds > 0 ? Math.trunc(resetSeconds * 1000) : null;
  // A reset time already in the past means the last reading belongs to the previous cycle.
  const expired = resetsAt !== null && resetsAt <= now;
  const limit = {
    window: prefix === 'Primary' ? 'primary' : 'secondary',
    label: windowLabel(minutes, fallbackLabel),
    usedPercent: expired ? null : usedPercent,
    state: expired ? 'stale' : planState(usedPercent),
    observedAt,
  };
  if (!expired && resetsAt !== null) limit.resetsAt = resetsAt;
  return limit;
}

function buildCard(file, now) {
  const quota = file && typeof file.quota === 'object' && file.quota !== null ? file.quota : null;
  const signals = quota && typeof quota.signals === 'object' && quota.signals !== null ? quota.signals : null;
  if (!signals) return null;

  const observedMs = quota && typeof quota.observed_at === 'string' ? Date.parse(quota.observed_at) : NaN;
  const observedAt = Number.isFinite(observedMs) && observedMs > 0 ? Math.min(Math.trunc(observedMs), now) : now;

  const limits = [];
  const primary = buildLimit(signals, 'Primary', '5 小时', observedAt, now);
  const secondary = buildLimit(signals, 'Secondary', '每周', observedAt, now);
  if (primary) limits.push(primary);
  if (secondary) limits.push(secondary);
  if (limits.length === 0) return null;

  const idPart = cleanText(String(file.auth_index || file.id || file.name || ''), 80).replace(/[^A-Za-z0-9._-]+/g, '-') || 'account';
  const accountLabel = cleanText(String(file.label || file.email || file.account || file.name || idPart), 80) || idPart;
  const plan = cleanText(String(signals['X-Codex-Plan-Type'] || ''), 40);
  const card = {
    id: `codex-${idPart}`,
    title: `Codex · ${accountLabel}`,
    brand: 'codex',
    observedAt,
    limits,
    state: limits.some((limit) => limit.state === 'stale') ? 'stale' : 'ready',
  };
  if (plan) card.tier = plan;
  return card;
}

function buildQuotaPayload(authFiles, now, includeDisabled) {
  const files = authFiles && Array.isArray(authFiles.files) ? authFiles.files : null;
  if (!files) throw new Error('CPA 返回的数据没有 files 列表');
  const cards = [];
  const seen = new Set();
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    if (String(file.provider || file.type || '').toLowerCase() !== 'codex') continue;
    if (file.disabled === true && !includeDisabled) continue;
    const card = buildCard(file, now);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    cards.push(card);
    if (cards.length >= SOURCE_LIMIT) break;
  }
  cards.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return { version: 1, nextRefreshSeconds: 60, cards };
}

function explainStatus(status, body) {
  if (status === 401) return 'CPA 管理接口返回 401：请检查 CPAMP 管理员密钥。';
  if (status === 403) return 'CPA 管理接口返回 403：密钥无效，或当前 IP 因失败次数过多被暂时封禁。';
  if (status === 404) return 'CPA 管理接口返回 404：请检查 CPA 地址，并确认 CPA Manager Plus 已启用。';
  let detail = '';
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed.error === 'string') detail = `：${cleanText(parsed.error, 140)}`;
  } catch {}
  return `CPA 管理接口返回 HTTP ${status}${detail}`;
}

kettu.on('quota.read', async ({ now }) => {
  const baseUrlRaw = await kettu.call('settings.get', 'base_url');
  const adminKey = await kettu.call('settings.secret', 'admin_key');
  const includeDisabled = (await kettu.call('settings.get', 'include_disabled')) === true;
  const baseUrl = typeof baseUrlRaw === 'string' ? baseUrlRaw.trim().replace(/\/+$/, '') : '';
  if (!baseUrl) throw new Error('请在插件设置中填写 CPA 地址。');
  if (typeof adminKey !== 'string' || !adminKey.trim()) throw new Error('请在插件设置中填写 CPAMP 管理员密钥。');

  const response = await kettu.call('network.fetch', `${baseUrl}/v0/management/auth-files`, {
    method: 'GET',
    headers: { authorization: `Bearer ${adminKey.trim()}`, accept: 'application/json' },
    timeoutMs: 9000,
  });
  if (response.status < 200 || response.status >= 300) throw new Error(explainStatus(response.status, response.body));
  let data;
  try { data = JSON.parse(response.body); } catch { throw new Error('CPA 管理接口返回的不是 JSON。'); }
  return buildQuotaPayload(data, typeof now === 'number' && Number.isFinite(now) ? now : Date.now(), includeDisabled);
});
