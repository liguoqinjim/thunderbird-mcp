'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const vm = require('node:vm');
const path = require('node:path');
const os = require('node:os');
const { loadThunderbirdHeaderParser } = require('./helpers/thunderbird-header-parser.cjs');
const source = fs.readFileSync(require.resolve('../extension/mcp_server/api.js'), 'utf8');
const mail = fs.readFileSync(require.resolve('../extension/scoped-mail.js'), 'utf8');
function snippet(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
const block = name => snippet(`// BEGIN ${name}`, `// END ${name}`);
const random = () => randomBytes(32).toString('hex');
const alias = 'orders@example.test';
async function fixture() {
  const prefs = new Map();
  const folders = new Map();
  function folder(key) {
    const f = { URI: `mailbox://${key}/Inbox`, server: { key }, msgDatabase: new Map() };
    folders.set(f.URI, f);
    return f;
  }
  const a = folder('account1'), b = folder('account2');
  function add(f, id, recipients) {
    const key = f.msgDatabase.size + 1;
    const raw = `Message-ID: <${id}>\r\nTo: ${recipients}\r\n\r\n${f.server.key} body ${alias}`;
    f.msgDatabase.set(key, { raw, messageSize: raw.length, folder: f, date: key * 1000000, messageId: id, subject: f.server.key + id,
      recipients, ccList: alias, bccList: alias, body: `${f.server.key} body ${alias}`, isRead: false });
  }
  add(a, 'same', alias);
  add(b, 'same', alias);
  for (const [i, to] of ['', 'Orders@example.test', 'orders+tag@example.test', 'orders@example.test.net',
    `"${alias}" <other@example.test>`, 'not-an-address', 'ord.ers@example.test'].entries()) add(a, 'hidden' + i, to);
  add(a, 'multi', 'other@example.test, Orders <orders@EXAMPLE.TEST>');
  const denied = new Set();
  let handler;
  const runtime = {
    TextEncoder, authToken: random(), generateAuthToken: random, listenAll: false,
    Services: { prefs: { prefHasUserValue: k => prefs.has(k), getStringPref: (k, d) => prefs.get(k) ?? d,
      setStringPref: (k, v) => prefs.set(k, v), getBoolPref: k => prefs.get(k), setBoolPref: (k, v) => prefs.set(k, v) },
    scriptloader: { loadSubScript(url, scope) { assert.equal(url, 'resource://thunderbird-mcp/scoped-mail.js'); vm.runInNewContext(mail, scope); } } },
    Ci: { nsMsgFolderFlags: { ImapNoselect: 1 } },
    Cc: { '@mozilla.org/security/hash;1': { createInstance() {
      const hash = createHash('sha256');
      return { init() {}, update: bytes => hash.update(bytes), finish: () => hash.digest('latin1') };
    } } },
    MailServices: { ...loadThunderbirdHeaderParser(), folderLookup: { getFolderForURL: p => folders.get(p) },
      accounts: { findAccountForServer: s => s, getAccount: k => ({ incomingServer: { rootFolder: k === 'account1' ? a : b } }) } },
    server: { registerPathHandler(_route, fn) { handler = fn; } },
    isListenAllEnabled: () => false, isAccountAllowed: k => !denied.has(k), isToolEnabled: n => !denied.has(n),
    isVirtualFolder: f => f.virtual, hasRecordedEncryption: h => h.encrypted, getUserTags: () => [],
    async scanFolderCooperatively(f, scan, visit) {
      await new Promise(resolve => setImmediate(resolve));
      for (const [key, hdr] of f.msgDatabase) visit(hdr, key);
      return { complete: true };
    },
    getLiveMessageHeader: (db, k, id) => db.get(k)?.messageId === id && db.get(k),
    readCompleteRawMessage: async hdr => hdr.raw, classifyRawMessageReadSafety: () => 'clear',
    extractBodyPartFromRawMime: text => ({ text }), hasInlinePgpArmor: () => false, stripInvisibleCharacters: s => s,
    MAX_REQUEST_BODY: 1000000, readRequestBody: r => r.body, sanitizeToolResultText: v => v,
    MCP_EXTRA_CONTENT_BLOCKS: Symbol(),
  };
  vm.runInNewContext([block('MAILBOX ADDRESS PATTERNS'), source.match(/^const AUTH_TOKEN_PATTERN = .*$/m)[0],
    block('ACCESS KEY POLICY'), snippet('function timingSafeEqual(', '// BEGIN SERVER ACCESS HELPERS'),
    snippet('function buildToolResultContent(', '// END INLINE IMAGE CONTENT HELPERS'), block('SCOPED DISPATCH'),
    snippet('function findRawMimeHeaderBodySplit(', 'function splitRawMimeHeaderParameters('),
    snippet('function normalizeHeaderMessageId(', 'function lookupHeaderInDatabase('),
    block('MCP HTTP HANDLER'), `this.admin = { ${block('ACCESS KEY ADMIN')} };`].join('\n'), runtime);
  runtime.admin.getAccountAccessConfig = () => ({ accounts: ['account1', 'account2'].map(id => ({ id, allowed: true })) });
  const manage = (action, data = {}) => runtime.admin.manageAccessKeys(action, data);
  const A = (await manage('create', { id: 'A', accountKey: 'account1' })).token;
  const B = (await manage('create', { id: 'B', accountKey: 'account2' })).token;
  const C = (await manage('create', { id: 'C', accountKey: 'account1', toAllowlist: [alias] })).token;
  assert.ok(A && B && C);
  await manage('enable');
  function request(token, body, peerAddress) {
    return new Promise(resolve => {
      let status, output = '';
      handler({ body, peerAddress, method: 'POST', getHeader: k => k === 'Authorization' ? `Bearer ${token}` : k === 'X-Forwarded-For' ? '192.168.1.1' : String(body.length) },
        { processAsync() {}, setStatusLine(_, code) { status = code; }, setHeader() {}, write(s) { output += s; },
          finish() { resolve({ status, json: JSON.parse(output) }); } });
    });
  }
  async function call(token, name, args = {}) {
    const { json } = await request(token, JSON.stringify({ id: 1, jsonrpc: '2.0', method: name ? 'tools/call' : 'tools/list', params: { name, arguments: args } }));
    return json.error || json.result.tools || JSON.parse(json.result.content[0].text);
  }
  return { A, B, C, a, b, add, request, manage, call, prefs, denied, runtime };
}

test('per-key edits keep the bearer but replace accounts and tools, rejecting stale and invalid grants', async () => {
  const { A, B, a, b, call, manage, denied } = await fixture();
  const list = async token => (await call(token)).map(t => t.name);
  const previous = async () => JSON.stringify((await manage('list')).keys.find(k => k.id === 'A'));
  const data = { previous: await previous(), id: 'A', accountKeys: ['account2'], tools: ['searchMessages'] };
  const pending = call(A, 'getMessage', { folderPath: a.URI, messageId: 'same' });
  assert.equal((await manage('edit', data)).error, undefined);
  assert.equal((await pending).code, -32000);
  assert.deepEqual(await list(A), ['searchMessages']);
  assert.deepEqual(await list(B), ['searchMessages', 'getMessage']);
  assert.deepEqual((await call(A, 'searchMessages')).messages.map(m => m.folderPath), [b.URI]);
  assert.equal((await call(A, 'getMessage', { folderPath: b.URI, messageId: 'same' })).code, -32000);
  assert.ok((await manage('edit', { ...data, tools: ['getMessage'] })).error);
  data.previous = await previous();
  for (const tools of [[], ['sendMessage'], ['getMessage', 'getMessage'], null]) {
    assert.ok((await manage('edit', { ...data, tools })).error);
  }
  await manage('edit', { ...data, tools: ['getMessage'] });
  assert.deepEqual(await list(A), ['getMessage']);
  assert.equal((await call(A, 'searchMessages')).code, -32000);
  assert.match((await call(A, 'getMessage', { folderPath: b.URI, messageId: 'same' })).body, /account2/);
  denied.add('getMessage');
  assert.deepEqual(await list(A), []);
  assert.equal((await call(A, 'getMessage', { folderPath: b.URI, messageId: 'same' })).code, -32000);
});

test('multi-account keys merge pages, enforce To on both accounts and respect global removal', async () => {
  const { a, b, manage, call, denied, add } = await fixture();
  for (const accountKeys of [[], ['account1', 'account1'], ['account1', 'unknown']]) {
    assert.ok((await manage('create', { id: 'bad', accountKeys })).error);
  }
  const { token } = await manage('create', { id: 'both', accountKeys: ['account1', 'account2'], toAllowlist: ['orders@example.test'] });
  add(b, 'hidden', 'someone@example.test');
  const search = args => call(token, 'searchMessages', args);
  const read = folder => call(token, 'getMessage', { folderPath: folder.URI, messageId: 'same' });
  const page = await search({ maxResults: 2 });
  assert.deepEqual(page.messages.map(m => m.id), ['multi', 'same']);
  assert.equal(page.hasMore, true);
  assert.deepEqual((await search({ offset: 2 })).messages.map(m => m.folderPath), [b.URI]);
  assert.match((await read(b)).body, /account2/);
  denied.add('account2');
  assert.ok(!(await read(b)).body);
  assert.match((await read(a)).body, /account1/);
  assert.deepEqual((await search()).messages.map(m => m.folderPath), [a.URI, a.URI]);
});

test('MCP: per-request account and own To before pagination and reads', async () => {
  const { A, B, C, a, b, add, call, denied } = await fixture();
  const search = (token, args) => call(token, 'searchMessages', args);
  const read = (token, f, messageId) => call(token, 'getMessage', { folderPath: f.URI, messageId });
  const [first, second, restricted] = await Promise.all([search(A), search(B), search(C)]);
  assert.equal(first.messages.length, 9);
  assert.ok(first.messages.every(m => m.folderPath === a.URI));
  assert.deepEqual(second.messages.map(m => m.folderPath), [b.URI]);
  assert.deepEqual(restricted.messages.map(m => m.id), ['multi', 'same']);
  assert.equal((await search(C, { maxResults: 1 })).hasMore, true);
  assert.equal((await search(C, { maxResults: 1, offset: 1 })).hasMore, false);
  assert.deepEqual(await search(C, { query: 'hidden' }), { messages: [], hasMore: false });
  assert.match((await read(C, a, 'same')).body, /account1/);
  const hdr = a.msgDatabase.get(1);
  const original = hdr.raw;
  hdr.raw += '\r\nFrom - adjacent message\r\nprivate';
  assert.equal((await read(C, a, 'same')).code, -32000);
  hdr.raw = original.replace('orders', 'hidden');
  assert.equal((await read(C, a, 'same')).code, -32000);
  hdr.raw = original;
  assert.match((await read(B, b, 'same')).body, /account2/);
  assert.equal(a.msgDatabase.get(1).isRead, false);
  const unavailable = await read(A, a, 'missing');
  assert.equal(unavailable.code, -32000);
  for (const response of await Promise.all([read(A, b, 'same'), read(B, a, 'same'), read(C, b, 'same'), read(C, a, 'hidden4'),
    search(A, { folderPath: b.URI }), search(C, { countOnly: true }), search(C, { searchBody: true }),
    call(C, 'getMessage', { folderPath: a.URI, messageId: 'same', rawSource: true }), call(A, 'listAccounts'), call(A, 'sendMail')])) {
    assert.deepEqual(response, unavailable);
  }
  add(a, 'same', alias);
  assert.deepEqual(await read(A, a, 'same'), unavailable);
  a.virtual = true;
  assert.deepEqual(await search(A), unavailable);
  a.virtual = false;
  denied.add('getMessage');
  assert.deepEqual((await call(A)).map(t => t.name), ['searchMessages']);
  assert.deepEqual(await read(A, a, 'multi'), unavailable);
  denied.add('account1');
  assert.deepEqual(await search(A), unavailable);
});

test('MCP: corrupt settings, legacy, disabled, expired and in-flight revoked keys fail closed', async () => {
  const { A, B, request, prefs, manage, runtime, call } = await fixture();
  const list = () => manage('list');
  assert.ok(!JSON.stringify((await list()).keys).includes(A));
  assert.ok((await manage('create', { id: 'bad', accountKey: 'account1', toAllowlist: [] })).error);
  const expired = await manage('create', { id: 'old', accountKey: 'account1', expiresAt: new Date(0).toISOString() });
  const pending = call(A, 'searchMessages');
  await manage('revoke', (await list()).keys[0]);
  assert.equal((await pending).code, -32000);
  for (const key of [A, random(), runtime.authToken, expired.token]) assert.equal((await request(key, '{}')).status, 403);
  assert.equal((await call(B)).length, 2);
  prefs.set('extensions.thunderbird-mcp.accessKeys', '{');
  assert.equal((await request(B, '{}')).status, 403);
  assert.equal((await request(runtime.authToken, '{}')).status, 403);
});

test('LAN mode checks the socket peer, not forwarded headers, and still requires a key', async () => {
  const { runtime, request, A, manage } = await fixture();
  runtime.listenAll = true;
  runtime.isListenAllEnabled = () => true;
  assert.equal((await manage('enable')).enabled, true);
  const body = JSON.stringify({ id: 1, method: 'tools/list' });
  for (const ip of ['127.0.0.1', '::1', '192.168.0.1', '192.168.255.254', '::ffff:192.168.1.2']) {
    assert.equal((await request(A, body, ip)).status, 200);
    assert.equal((await request(runtime.authToken, body, ip)).status, 403);
  }
  for (const ip of [undefined, '10.0.0.1', '192.169.1.2', '192.168.0.999', '203.0.113.1', '192.168.0.1.invalid']) {
    assert.equal((await request(A, body, ip)).status, 403);
  }
  const { readBridgeConfig } = require('./helpers/bridge.cjs');
  const env = { THUNDERBIRD_MCP_HOST: 'proxy.example.test', THUNDERBIRD_MCP_API_KEY: A, THUNDERBIRD_MCP_CONNECTION_FILE: '/private/connection.json' };
  assert.throws(() => readBridgeConfig(env), /HTTPS/);
  assert.equal(readBridgeConfig({ ...env, THUNDERBIRD_MCP_HTTPS: '1' }).host, 'proxy.example.test');
});

test('stdio bridge sends client credential to actual MCP handler, never retries legacy', async t => {
  const { A, C, request, runtime } = await fixture();
  const received = [];
  const server = http.createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const token = req.headers.authorization.slice(7);
    received.push(token);
    const { status, json } = await request(token, data);
    res.writeHead(status).end(JSON.stringify(json));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'connection.json');
  fs.writeFileSync(file, JSON.stringify({ port: server.address().port, token: runtime.authToken }), { mode: 0o600 });
  async function send(key) {
    const child = spawn(process.execPath, [require.resolve('../mcp-bridge.cjs')], { env: {
      THUNDERBIRD_MCP_CONNECTION_FILE: file, THUNDERBIRD_MCP_API_KEY: key, THUNDERBIRD_MCP_DEBUG: '1',
    } });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'searchMessages', arguments: {} } }) + '\n');
    await new Promise(resolve => child.on('close', resolve));
    assert.ok(!err.includes(key) && !out.includes(key));
    return JSON.parse(out);
  }
  for (const [key, expected] of [[A, 9], [C, 2]]) {
    const response = await send(key);
    assert.equal(JSON.parse(response.result.content[0].text).messages.length, expected);
  }
  assert.ok((await send(random())).error);
  assert.equal(received.length, 3);
  assert.ok(!received.includes(runtime.authToken));
});
