/**
 * Reaplica o filtro do YouTube nas abas que já estavam abertas.
 *
 * Recarregar a extensão órfã os content scripts das abas existentes: o
 * contexto deles é invalidado, o listener de `storage.onChanged` morre e nada
 * mais responde até a página ser atualizada. Com a injeção, o filtro volta ao
 * vivo na hora — ligar o interruptor no popup passa a valer sem refresh, como
 * nas abas abertas depois.
 *
 * A injeção é idempotente: os arquivos puros apenas recriam o global e o
 * filtro tem guarda contra dupla execução. O `block-guard.js` fica de fora de
 * propósito — ele não é idempotente e o bloqueio de navegação é do
 * `declarativeNetRequest`, que nunca depende de script vivo.
 *
 * Aba com o content script vivo não precisa dos dez arquivos de novo: ele
 * responde ao handshake e relê as preferências, o que devolve o estado novo
 * sem colocar a main thread da página para reexecutar tudo. A injeção fica
 * reservada às abas cujo script morreu (extensão recarregada/atualizada).
 */
const FILTER_SCRIPTS = [
  'src/content/age-core.js',
  'src/content/keyword-core.js',
  'src/content/channel-rules.js',
  'src/shared/settings-contract.js',
  'src/content/youtube-dom.js',
  'src/content/content-runtime.js',
  'src/content/content-settings.js',
  'src/content/channel-catalog.js',
  'src/content/channel-button.js',
  'src/content/age-filter.js',
];

const CONTENT_SCRIPT_PROBE_ACTION = 'probeFilterContentScript';

export async function injectFilterIntoOpenTabs() {
  if (!chrome.tabs || !chrome.scripting) return;

  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
    const injections = [];
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      injections.push(injectIntoTab(tab.id));
    }
    await Promise.all(injections);
  } catch (error) {
    // Sem permissão ou sem abas acessíveis: não há o que reviver.
    console.warn('Could not re-inject the YouTube filter into open tabs.', error);
  }
}

/**
 * Atualiza o filtro das abas abertas sem esperar a main thread delas.
 *
 * O service worker chama isto depois de responder ao popup. Cada aba viva
 * recebe o handshake, que a faz reler as preferências; só as abas sem content
 * script (contexto órfão de uma extensão recarregada) pagam a injeção.
 */
export async function refreshFilterInOpenTabs() {
  if (!chrome.tabs || !chrome.scripting) return;

  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
    const refreshes = [];
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      refreshes.push(refreshTab(tab.id));
    }
    await Promise.all(refreshes);
  } catch (error) {
    console.warn('Could not refresh the YouTube filter in open tabs.', error);
  }
}

async function refreshTab(tabId) {
  if (await hasCurrentContentScript(tabId)) return;
  await injectIntoTab(tabId);
}

/**
 * O content script atual responde com a própria versão e, de quebra, relê as
 * preferências gravadas. Sem resposta, o contexto morreu: a aba precisa da
 * injeção para voltar a filtrar sem refresh.
 */
async function hasCurrentContentScript(tabId) {
  if (typeof chrome.tabs.sendMessage !== 'function') return false;
  try {
    const response = await chrome.tabs.sendMessage(tabId, { action: CONTENT_SCRIPT_PROBE_ACTION });
    return Boolean(response) && response.ok === true && response.version === extensionVersion();
  } catch (error) {
    return false;
  }
}

function extensionVersion() {
  try {
    return chrome.runtime.getManifest().version;
  } catch (error) {
    return '';
  }
}

async function injectIntoTab(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [...FILTER_SCRIPTS] });
  } catch (error) {
    // Aba descartada, carregando ou sem permissão: o refresh da página resolve.
    console.warn('Could not re-inject the YouTube filter into an open tab.', error);
  }
}
