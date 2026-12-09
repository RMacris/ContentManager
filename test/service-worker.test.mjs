/**
 * O caminho de salvamento do service worker, sem navegador.
 *
 * A resposta ao popup não pode ficar presa na injeção: uma aba com o filtro
 * pesado segura a main thread por segundos e o controle do popup ficava
 * desabilitado todo esse tempo. Esta suíte prende a injeção e prova que a
 * resposta sai antes, que o status continua respondendo e que a injeção ainda
 * termina depois.
 */
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

const storage = {
  blockedUrls: [],
  hideOldVideos: true,
  hideGamesAndAds: true,
  maxAgeHours: 72,
  channelMode: 'off',
  blockKeywords: false,
  blockedKeywords: null,
  blockedChannels: null,
  selectedChannels: null,
  allowedChannels: null,
};

let messageListener = null;
let injectedTabs = [];
let injectionStarts = [];
let blockInjections = null;
let probedTabs = [];
let liveContentScript = false;

globalThis.chrome = {
  runtime: {
    getURL: () => 'chrome-extension://test-extension/',
    getManifest: () => ({ version: 'test-version' }),
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: {
      addListener(listener) {
        messageListener = listener;
      },
    },
  },
  tabs: {
    async query() {
      return [{ id: 7 }];
    },
    async sendMessage(tabId, message) {
      probedTabs.push({ tabId, message });
      if (!liveContentScript) {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      return { ok: true, version: 'test-version' };
    },
  },
  scripting: {
    async executeScript({ target }) {
      injectionStarts.push(target.tabId);
      if (blockInjections !== null) await blockInjections.promise;
      injectedTabs.push(target.tabId);
    },
  },
  storage: {
    sync: {
      async get(defaults) {
        return { ...defaults, ...storage };
      },
      async set(patch) {
        Object.assign(storage, patch);
      },
    },
    local: {
      async get(defaults) {
        return { ...defaults };
      },
      async set() {},
    },
    onChanged: { addListener() {} },
  },
  declarativeNetRequest: {
    async getDynamicRules() {
      return [];
    },
    async updateDynamicRules() {},
  },
};

await import('../src/background/service-worker.js?service-worker-test');

beforeEach(() => {
  storage.hideOldVideos = true;
  storage.hideGamesAndAds = true;
  storage.maxAgeHours = 72;
  storage.channelMode = 'off';
  storage.blockKeywords = false;
  storage.blockedKeywords = null;
  storage.blockedChannels = null;
  storage.selectedChannels = null;
  storage.allowedChannels = null;
  injectedTabs = [];
  injectionStarts = [];
  blockInjections = null;
  probedTabs = [];
  liveContentScript = false;
});

function deferred() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function dispatch(message) {
  return new Promise((resolve) => {
    assert.equal(messageListener(message, {}, resolve), true, 'the listener keeps the channel open');
  });
}

async function withTimeout(promise, ms) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function waitFor(condition, label, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('saveSettings answers before a busy tab finishes the refresh', async () => {
  blockInjections = deferred();

  const reply = dispatch({ action: 'saveSettings', patch: { hideOldVideos: false } });
  await waitFor(() => injectionStarts.length === 1, 'the refresh to reach the tab');

  const response = await withTimeout(reply, 1000);

  assert.equal(response.action, 'saveSettings');
  assert.equal(response.ok, true);
  assert.equal(response.settings.hideOldVideos, false);
  assert.equal(storage.hideOldVideos, false, 'the settings are persisted before the reply');
  assert.deepEqual(injectedTabs, [], 'the injection is still pending when the reply arrives');

  const status = await withTimeout(dispatch({ action: 'status' }), 1000);
  assert.equal(status.action, 'status');
  assert.equal(status.settings.hideOldVideos, false);

  blockInjections.release();
  await waitFor(() => injectedTabs.length === 1, 'the deferred injection to finish');
  assert.deepEqual(injectedTabs, [7]);
});

test('saveSettings does not inject a tab whose content script answers the handshake', async () => {
  liveContentScript = true;

  const response = await withTimeout(
    dispatch({ action: 'saveSettings', patch: { maxAgeHours: 336 } }),
    1000,
  );

  assert.equal(response.ok, true);
  assert.equal(response.settings.maxAgeHours, 336);
  await waitFor(() => probedTabs.length === 1, 'the live tab to be probed');
  assert.deepEqual(probedTabs[0].message, { action: 'probeFilterContentScript' });
  assert.deepEqual(injectionStarts, [], 'a current content script is not injected again');
});
