const defaultSettings = {
  targetLanguage: "EN-US",
  targetLanguageLabel: "English (American)",
  enabledProviders: ["google"],
  autoTranslateSelection: false
};
const MAX_HISTORY_ITEMS = 100;
const TRANSLATION_CACHE_STORAGE_KEY = "translationCache";
const PAGE_TRANSLATION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const GLOBAL_TRANSLATION_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_TRANSLATION_CACHE_ITEMS = 500;
const LLM_REQUEST_TIMEOUT_MS = 60 * 1000;
const DEFAULT_LLM_SYSTEM_PROMPT =
  "You are a translator. Translate the user's text into {{target_language}}. " +
  "Reply with the translation only, without explanations.";
const recentAutoSelections = new Map();
let pendingFieldTranslationPopup = false;

chrome.commands.onCommand.addListener((command) => {
  if (command !== "translate_focused_field") {
    return;
  }

  handleTranslateFocusedFieldCommand().catch((error) => {
    console.error("Could not translate the focused text field.", error);
  });
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(
    [
      "targetLanguage",
      "targetLanguageLabel",
      "enabledProviders",
      "autoTranslateSelection"
    ],
    ({
      targetLanguage,
      targetLanguageLabel,
      enabledProviders,
      autoTranslateSelection
    }) => {
      const nextSettings = {};

      if (!targetLanguage) {
        nextSettings.targetLanguage = defaultSettings.targetLanguage;
      }

      if (!targetLanguageLabel) {
        nextSettings.targetLanguageLabel = defaultSettings.targetLanguageLabel;
      }

      if (!Array.isArray(enabledProviders)) {
        nextSettings.enabledProviders = defaultSettings.enabledProviders;
      }

      if (typeof autoTranslateSelection !== "boolean") {
        nextSettings.autoTranslateSelection = defaultSettings.autoTranslateSelection;
      }

      if (Object.keys(nextSettings).length) {
        chrome.storage.sync.set(nextSettings);
      }
    }
  );

  chrome.storage.local.get(
    ["lastTranslationRun", "translationHistory"],
    ({ lastTranslationRun, translationHistory }) => {
      const nextState = {};

      if (typeof lastTranslationRun === "undefined") {
        nextState.lastTranslationRun = null;
      }

      if (!Array.isArray(translationHistory)) {
        nextState.translationHistory = [];
      }

      if (Object.keys(nextState).length) {
        chrome.storage.local.set(nextState);
      }
    }
  );

  console.log("Hello Translate extension installed.");
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "CONSUME_POPUP_INTENT") {
    const intent = pendingFieldTranslationPopup
      ? "field-translation"
      : "default";
    pendingFieldTranslationPopup = false;
    sendResponse({ intent });
    return;
  }

  if (message?.type === "RUN_TRANSLATION") {
    handleTranslateCommand()
      .then((result) => {
        sendResponse(result);
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          message: error.message || "Translation failed."
        });
      });

    return true;
  }

  if (message?.type === "TEST_PROVIDER") {
    testProvider(message)
      .then((result) => {
        sendResponse(result);
      })
      .catch((error) => {
        sendResponse({
          provider: message.provider,
          ok: false,
          error: error.message || "Provider test failed."
        });
      });

    return true;
  }

  if (message?.type === "GET_TRANSLATION_HISTORY") {
    chrome.storage.local.get(["translationHistory"], ({ translationHistory = [] }) => {
      sendResponse({
        history: translationHistory
      });
    });

    return true;
  }

  if (message?.type === "CLEAR_TRANSLATION_HISTORY") {
    chrome.storage.local.set({
      translationHistory: []
    }).then(() => {
      sendResponse({
        ok: true
      });
    });

    return true;
  }

  if (message?.type === "AUTO_TRANSLATE_SELECTION_READY") {
    handleAutoTranslateSelection(message, _sender)
      .then((result) => {
        sendResponse(result);
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          message: error.message || "Auto translate failed."
        });
      });

    return true;
  }
});

async function handleTranslateFocusedFieldCommand() {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });
  const windowId = tab?.windowId;

  if (!tab?.id) {
    await storeFieldTranslationError("No active tab found.");
    await openFieldTranslationPopup(windowId);
    return;
  }

  try {
    const field = await sendMessageToTab(tab.id, {
      type: "GET_FOCUSED_TEXT_FIELD"
    });

    if (!field?.ok) {
      throw new Error(field?.message || "Focus an editable text field first.");
    }

    const settings = await loadTranslationSettings();
    const { targetLanguage } = settings;
    const results = await runEnabledProvidersWithCache({
      settings,
      text: field.value,
      pageUrl: field.pageUrl,
      contextText: buildTranslationContext({
        pageTitle: field.pageTitle,
        contextText: field.contextText
      }),
      sourceLanguageHint: normalizeSourceLanguageHint(field.pageLanguage)
    });
    const successfulResult = results.find((result) => result.ok);

    if (!successfulResult) {
      await storeTranslationRun({
        mode: "field",
        pageTitle: field.pageTitle,
        pageUrl: field.pageUrl,
        sourceText: field.value,
        targetLanguage,
        results
      });
      await openFieldTranslationPopup(windowId);
      return;
    }

    const replacement = await sendMessageToTab(tab.id, {
      type: "REPLACE_FOCUSED_TEXT_FIELD",
      fieldToken: field.fieldToken,
      translatedText: successfulResult.translatedText
    });

    if (!replacement?.ok) {
      results.push({
        provider: "extension",
        ok: false,
        error: replacement?.message || "Could not update the focused text field."
      });
    }

    await storeTranslationRun({
      mode: "field",
      pageTitle: field.pageTitle,
      pageUrl: field.pageUrl,
      sourceText: field.value,
      targetLanguage,
      results
    });
  } catch (error) {
    await storeFieldTranslationError(error.message || "Field translation failed.");
  }

  await openFieldTranslationPopup(windowId);
}

async function storeFieldTranslationError(message) {
  await storeTranslationRun({
    mode: "field",
    sourceText: "",
    results: [{ provider: "extension", ok: false, error: message }]
  });
}

async function openFieldTranslationPopup(windowId) {
  pendingFieldTranslationPopup = true;

  try {
    if (typeof windowId === "number") {
      await chrome.action.openPopup({ windowId });
    } else {
      await chrome.action.openPopup();
    }
  } catch (error) {
    pendingFieldTranslationPopup = false;
    console.warn("Could not open the translation popup.", error);
  }
}

async function handleTranslateCommand() {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  if (!tab?.id) {
    return {
      ok: false,
      message: "No active tab found."
    };
  }

  try {
    const {
      selectedText,
      contextText = "",
      pageLanguage = "",
      pageTitle = "",
      pageUrl = ""
    } = await getSelectedTextFromTab(tab.id);

    if (!selectedText) {
      await storeTranslationRun({
        sourceText: "",
        results: [
          {
            provider: "extension",
            ok: false,
            error: "Select some text first."
          }
        ]
      });
      return {
        ok: false,
        message: "Select some text first."
      };
    }

    const settings = await loadTranslationSettings();
    const { targetLanguage } = settings;

    const results = await runEnabledProvidersWithCache({
      settings,
      text: selectedText,
      pageUrl,
      contextText: buildTranslationContext({
        pageTitle,
        contextText
      }),
      sourceLanguageHint: normalizeSourceLanguageHint(pageLanguage)
    });

    await storeTranslationRun({
      pageTitle,
      pageUrl,
      sourceText: selectedText,
      targetLanguage,
      results
    });
    return {
      ok: true,
      message: "Translation finished."
    };
  } catch (error) {
    await storeTranslationRun({
      sourceText: "",
      results: [
        {
          provider: "extension",
          ok: false,
          error: error.message || "Translation failed."
        }
      ]
    });
    return {
      ok: false,
      message: error.message || "Translation failed."
    };
  }
}

async function handleAutoTranslateSelection(message, sender) {
  const { autoTranslateSelection = false } = await chrome.storage.sync.get([
    "autoTranslateSelection"
  ]);

  if (!autoTranslateSelection) {
    return {
      ok: false,
      message: "Auto translate is disabled."
    };
  }

  const tabId = sender.tab?.id;
  const windowId = sender.tab?.windowId;
  const selectedText = (message?.selectedText || "").trim();

  if (!tabId || typeof windowId !== "number" || !selectedText) {
    return {
      ok: false,
      message: "No selection available."
    };
  }

  const dedupeKey = `${tabId}:${selectedText}`;
  const now = Date.now();
  const lastSeen = recentAutoSelections.get(dedupeKey) || 0;

  if (now - lastSeen < 1200) {
    return {
      ok: false,
      message: "Duplicate selection ignored."
    };
  }

  recentAutoSelections.set(dedupeKey, now);

  try {
    await chrome.action.openPopup({ windowId });
  } catch (error) {
    console.warn("Could not open popup automatically.", error);
  }

  return {
    ok: true,
    message: "Auto translate popup opened."
  };
}

async function translateWithGoogle({ apiKey, targetLanguage, text }) {
  const response = await fetch(
    "https://translation.googleapis.com/language/translate/v2",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey
      },
      body: JSON.stringify({
        q: text,
        target: targetLanguage,
        format: "text"
      })
    }
  );

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      payload?.error?.message || "Google Translate request failed.";
    throw new Error(message);
  }

  const translated = payload?.data?.translations?.[0];

  if (!translated?.translatedText) {
    throw new Error("Google Translate returned an empty response.");
  }

  return translated;
}

async function translateWithDeepl({
  apiKey,
  targetLanguage,
  text,
  contextText,
  sourceLanguageHint
}) {
  const endpoint = apiKey.endsWith(":fx")
    ? "https://api-free.deepl.com/v2/translate"
    : "https://api.deepl.com/v2/translate";
  const body = {
    text: [text],
    target_lang: targetLanguage
  };

  if (contextText) {
    body.context = contextText;
  }

  if (sourceLanguageHint) {
    body.source_lang = sourceLanguageHint;
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `DeepL-Auth-Key ${apiKey}`
    },
    body: JSON.stringify(body)
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message = payload?.message || "DeepL request failed.";
    throw new Error(message);
  }

  const translated = payload?.translations?.[0];

  if (!translated?.text) {
    throw new Error("DeepL returned an empty response.");
  }

  return {
    translatedText: translated.text,
    detectedSourceLanguage: translated.detected_source_language
  };
}

async function translateWithLlm({
  llm,
  targetLanguage,
  targetLanguageLabel,
  text
}) {
  const endpoint = buildLlmEndpoint(llm.baseUrl);
  const systemPrompt = (llm.systemPrompt || DEFAULT_LLM_SYSTEM_PROMPT)
    .replaceAll("{{target_language}}", targetLanguageLabel || targetLanguage);
  const headers = {
    "Content-Type": "application/json"
  };

  if (llm.apiKey) {
    headers.Authorization = `Bearer ${llm.apiKey}`;
  }

  let response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: llm.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: text }
        ],
        stream: false
      }),
      signal: AbortSignal.timeout(LLM_REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    throw new Error(await describeLlmNetworkError(endpoint, error));
  }

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const apiError = payload?.error;
    const message =
      (typeof apiError === "string" ? apiError : apiError?.message) ||
      payload?.message ||
      (response.status === 403
        ? "LLM server refused the request (HTTP 403). It may be blocking browser extensions; for Ollama set OLLAMA_ORIGINS=chrome-extension://*."
        : `LLM request failed with HTTP ${response.status}.`);
    throw new Error(message);
  }

  const content = payload?.choices?.[0]?.message?.content;
  const answer = (
    Array.isArray(content)
      ? content.map((part) => part?.text || "").join("")
      : String(content || "")
  ).trim();

  if (!answer) {
    throw new Error("LLM returned an empty response.");
  }

  return answer;
}

function buildLlmEndpoint(baseUrl) {
  let url;

  try {
    url = new URL(baseUrl);
  } catch (_error) {
    throw new Error("LLM base URL is not a valid URL.");
  }

  if (!/^https?:$/.test(url.protocol)) {
    throw new Error("LLM base URL must start with http:// or https://.");
  }

  const path = url.pathname.replace(/\/+$/, "");

  url.pathname = path.endsWith("/chat/completions")
    ? path
    : `${path}/chat/completions`;

  return url.toString();
}

async function describeLlmNetworkError(endpoint, error) {
  if (error?.name === "TimeoutError") {
    return "LLM request timed out.";
  }

  const origin = new URL(endpoint).origin;
  const hasAccess = await chrome.permissions
    .contains({ origins: [`${origin}/*`] })
    .catch(() => true);

  return hasAccess
    ? `Could not reach ${origin}: ${error?.message || "network error"}.`
    : `Chrome has no access to ${origin}. Open the extension settings and press Test in the LLM provider section to grant it.`;
}

async function loadTranslationSettings() {
  const {
    targetLanguage = defaultSettings.targetLanguage,
    targetLanguageLabel = "",
    enabledProviders = defaultSettings.enabledProviders
  } = await chrome.storage.sync.get([
    "targetLanguage",
    "targetLanguageLabel",
    "enabledProviders"
  ]);
  const {
    googleApiKey = "",
    deeplApiKey = "",
    llmBaseUrl = "",
    llmApiKey = "",
    llmModel = "",
    llmSystemPrompt = ""
  } = await chrome.storage.local.get([
    "googleApiKey",
    "deeplApiKey",
    "llmBaseUrl",
    "llmApiKey",
    "llmModel",
    "llmSystemPrompt"
  ]);

  return {
    targetLanguage: normalizeTargetLanguage(targetLanguage),
    targetLanguageLabel,
    enabledProviders,
    googleApiKey,
    deeplApiKey,
    llm: {
      baseUrl: llmBaseUrl,
      apiKey: llmApiKey,
      model: llmModel,
      systemPrompt: llmSystemPrompt
    }
  };
}

async function testProvider({ provider, text }) {
  return runProvider(provider, {
    settings: await loadTranslationSettings(),
    text: String(text || "").trim() || "Hello, world!",
    contextText: "",
    sourceLanguageHint: ""
  });
}

async function runProvider(
  provider,
  { settings, text, contextText, sourceLanguageHint }
) {
  const { targetLanguage } = settings;

  try {
    if (provider === "google") {
      if (!settings.googleApiKey) {
        throw new Error("Google API key is missing.");
      }

      const translated = await translateWithGoogle({
        apiKey: settings.googleApiKey,
        targetLanguage,
        text
      });

      return {
        provider,
        ok: true,
        translatedText: translated.translatedText,
        detectedSourceLanguage: translated.detectedSourceLanguage,
        targetLanguage
      };
    }

    if (provider === "deepl") {
      if (!settings.deeplApiKey) {
        throw new Error("DeepL API key is missing.");
      }

      const translated = await translateWithDeepl({
        apiKey: settings.deeplApiKey,
        targetLanguage,
        text,
        contextText,
        sourceLanguageHint
      });

      return {
        provider,
        ok: true,
        translatedText: translated.translatedText,
        detectedSourceLanguage: translated.detectedSourceLanguage,
        targetLanguage
      };
    }

    if (provider === "llm") {
      if (!settings.llm.baseUrl) {
        throw new Error("LLM base URL is missing.");
      }

      if (!settings.llm.model) {
        throw new Error("LLM model name is missing.");
      }

      return {
        provider,
        ok: true,
        translatedText: await translateWithLlm({
          llm: settings.llm,
          targetLanguage,
          targetLanguageLabel: settings.targetLanguageLabel,
          text
        }),
        model: settings.llm.model
      };
    }

    throw new Error("Unsupported provider.");
  } catch (error) {
    return {
      provider,
      ok: false,
      error: error.message || "Translation failed."
    };
  }
}

async function runEnabledProviders(options) {
  const { enabledProviders } = options.settings;

  if (!enabledProviders.length) {
    return [
      {
        provider: "extension",
        ok: false,
        error: "Enable at least one translation service in settings."
      }
    ];
  }

  return Promise.all(
    enabledProviders.map((provider) => runProvider(provider, options))
  );
}

// Cached results are only valid for the provider setup that produced them.
function buildProviderConfigKey({ enabledProviders, llm }) {
  return JSON.stringify([
    enabledProviders,
    enabledProviders.includes("llm")
      ? [llm.baseUrl, llm.model, llm.systemPrompt]
      : null
  ]);
}

async function runEnabledProvidersWithCache(options) {
  const cacheLookup = {
    pageUrl: options.pageUrl,
    configKey: buildProviderConfigKey(options.settings),
    sourceLanguage: normalizeCacheLanguage(
      options.sourceLanguageHint || "AUTO"
    ),
    targetLanguage: normalizeCacheLanguage(options.settings.targetLanguage),
    sourceText: options.text
  };
  const cachedResults = await getCachedTranslation(cacheLookup);

  if (cachedResults) {
    return cachedResults.map((result) => ({
      ...result,
      cached: true
    }));
  }

  const results = await runEnabledProviders(options);

  if (results.length && results.every((result) => result.ok)) {
    await storeCachedTranslation({
      ...cacheLookup,
      results
    });
  }

  return results;
}

async function getCachedTranslation({
  pageUrl,
  configKey,
  sourceLanguage,
  targetLanguage,
  sourceText
}) {
  const now = Date.now();
  const cache = await readTranslationCache();
  const pageKey = buildTranslationCacheKey({
    pageUrl,
    configKey,
    sourceLanguage,
    targetLanguage,
    sourceText
  });
  const globalKey = buildTranslationCacheKey({
    configKey,
    sourceLanguage,
    targetLanguage,
    sourceText
  });
  const entry = [pageKey, globalKey]
    .map((key) => cache[key])
    .find((candidate) => candidate?.expiresAt > now);

  if (!entry) {
    return null;
  }

  return structuredClone(entry.results);
}

async function storeCachedTranslation({
  pageUrl,
  configKey,
  sourceLanguage,
  targetLanguage,
  sourceText,
  results
}) {
  const now = Date.now();
  const cache = await readTranslationCache();
  const liveEntries = Object.entries(cache).filter(
    ([, entry]) => entry?.expiresAt > now
  );
  const nextCache = Object.fromEntries(liveEntries);
  const pageKey = buildTranslationCacheKey({
    pageUrl,
    configKey,
    sourceLanguage,
    targetLanguage,
    sourceText
  });
  const globalKey = buildTranslationCacheKey({
    configKey,
    sourceLanguage,
    targetLanguage,
    sourceText
  });

  nextCache[pageKey] = {
    expiresAt: now + PAGE_TRANSLATION_CACHE_TTL_MS,
    results
  };
  nextCache[globalKey] = {
    expiresAt: now + GLOBAL_TRANSLATION_CACHE_TTL_MS,
    results
  };

  const trimmedCache = Object.fromEntries(
    Object.entries(nextCache)
      .sort(([, left], [, right]) => right.expiresAt - left.expiresAt)
      .slice(0, MAX_TRANSLATION_CACHE_ITEMS)
  );

  await chrome.storage.local.set({
    [TRANSLATION_CACHE_STORAGE_KEY]: trimmedCache
  });
}

async function readTranslationCache() {
  const stored = await chrome.storage.local.get([
    TRANSLATION_CACHE_STORAGE_KEY
  ]);
  const cache = stored[TRANSLATION_CACHE_STORAGE_KEY];

  return cache && typeof cache === "object" && !Array.isArray(cache)
    ? cache
    : {};
}

function buildTranslationCacheKey({
  pageUrl,
  configKey,
  sourceLanguage,
  targetLanguage,
  sourceText
}) {
  return JSON.stringify(
    typeof pageUrl === "string"
      ? [pageUrl, configKey, sourceLanguage, targetLanguage, sourceText]
      : [configKey, sourceLanguage, targetLanguage, sourceText]
  );
}

function normalizeCacheLanguage(language) {
  return String(language || "AUTO").trim().toUpperCase() || "AUTO";
}

async function storeTranslationRun(lastTranslationRun) {
  const persistedRun = {
    ...lastTranslationRun,
    id: crypto.randomUUID(),
    createdAt: Date.now()
  };
  const { translationHistory = [] } = await chrome.storage.local.get([
    "translationHistory"
  ]);

  await chrome.storage.local.set({
    lastTranslationRun: persistedRun,
    translationHistory: [persistedRun, ...translationHistory].slice(
      0,
      MAX_HISTORY_ITEMS
    )
  });
}

async function getSelectedTextFromTab(tabId) {
  return sendMessageToTab(tabId, {
    type: "GET_SELECTION_TEXT"
  });
}

async function sendMessageToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    const noReceiver =
      chrome.runtime.lastError?.message ||
      error?.message ||
      "Could not reach the page.";

    throw new Error(
      /Receiving end does not exist/i.test(noReceiver)
        ? "Refresh the page once after reloading the extension, then try again."
        : noReceiver
    );
  }
}

function normalizeTargetLanguage(language) {
  const normalized = String(language || "").trim().toUpperCase();

  if (normalized === "EN") {
    return "EN-US";
  }

  if (normalized === "RU") {
    return "RU";
  }

  return normalized || "EN-US";
}

function buildTranslationContext({ pageTitle, contextText }) {
  const normalizedContext = normalizeContextText(contextText);
  const contextParts = [];

  if (pageTitle) {
    contextParts.push(`Page title: ${normalizeContextText(pageTitle)}`);
  }

  if (normalizedContext) {
    contextParts.push(`Surrounding text: ${normalizedContext}`);
  }

  const combined = contextParts.join("\n");

  if (!combined) {
    return "";
  }

  return trimContextText(combined);
}

function normalizeContextText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function trimContextText(text) {
  return text.slice(0, 800);
}

function normalizeSourceLanguageHint(language) {
  const normalized = String(language || "")
    .trim()
    .replace(/_/g, "-")
    .toUpperCase();

  if (!normalized) {
    return "";
  }

  return normalized.split("-")[0];
}
