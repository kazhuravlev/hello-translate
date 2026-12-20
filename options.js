const targetLanguageInput = document.getElementById("target-language");
const autoTranslateSelectionInput = document.getElementById(
  "auto-translate-selection"
);
const useGoogleInput = document.getElementById("use-google");
const googleApiKeyInput = document.getElementById("google-api-key");
const useDeeplInput = document.getElementById("use-deepl");
const deeplApiKeyInput = document.getElementById("deepl-api-key");
const useLlmInput = document.getElementById("use-llm");
const llmBaseUrlInput = document.getElementById("llm-base-url");
const llmApiKeyInput = document.getElementById("llm-api-key");
const llmModelInput = document.getElementById("llm-model");
const llmSystemPromptInput = document.getElementById("llm-system-prompt");
const clearHistoryButton = document.getElementById("clear-history");
const historyList = document.getElementById("history-list");
const status = document.getElementById("status");

const fallbackTargetLanguages = [
  { language: "AR", name: "Arabic" },
  { language: "BG", name: "Bulgarian" },
  { language: "CS", name: "Czech" },
  { language: "DA", name: "Danish" },
  { language: "DE", name: "German" },
  { language: "EL", name: "Greek" },
  { language: "EN-GB", name: "English (British)" },
  { language: "EN-US", name: "English (American)" },
  { language: "ES", name: "Spanish" },
  { language: "ET", name: "Estonian" },
  { language: "FI", name: "Finnish" },
  { language: "FR", name: "French" },
  { language: "HU", name: "Hungarian" },
  { language: "ID", name: "Indonesian" },
  { language: "IT", name: "Italian" },
  { language: "JA", name: "Japanese" },
  { language: "KO", name: "Korean" },
  { language: "LT", name: "Lithuanian" },
  { language: "LV", name: "Latvian" },
  { language: "NB", name: "Norwegian (Bokmal)" },
  { language: "NL", name: "Dutch" },
  { language: "PL", name: "Polish" },
  { language: "PT-BR", name: "Portuguese (Brazilian)" },
  { language: "PT-PT", name: "Portuguese (European)" },
  { language: "RO", name: "Romanian" },
  { language: "RU", name: "Russian" },
  { language: "SK", name: "Slovak" },
  { language: "SL", name: "Slovenian" },
  { language: "SV", name: "Swedish" },
  { language: "TR", name: "Turkish" },
  { language: "UK", name: "Ukrainian" },
  { language: "ZH", name: "Chinese (simplified)" }
];

const providerLabels = {
  google: "Google",
  deepl: "DeepL",
  llm: "LLM",
  extension: "Extension"
};

async function loadSettings() {
  const {
    targetLanguage: storedTargetLanguage = "EN-US",
    enabledProviders = ["google"],
    autoTranslateSelection = false,
    targetLanguageLabel = "English (American)"
  } = await chrome.storage.sync.get([
    "targetLanguage",
    "enabledProviders",
    "autoTranslateSelection",
    "targetLanguageLabel"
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
  const targetLanguage = normalizeTargetLanguage(storedTargetLanguage);

  await loadTargetLanguageOptions({
    deeplApiKey,
    selectedLanguage: targetLanguage,
    selectedLabel: targetLanguageLabel
  });
  autoTranslateSelectionInput.checked = autoTranslateSelection;
  useGoogleInput.checked = enabledProviders.includes("google");
  googleApiKeyInput.value = googleApiKey;
  useDeeplInput.checked = enabledProviders.includes("deepl");
  deeplApiKeyInput.value = deeplApiKey;
  useLlmInput.checked = enabledProviders.includes("llm");
  llmBaseUrlInput.value = llmBaseUrl;
  llmApiKeyInput.value = llmApiKey;
  llmModelInput.value = llmModel;
  llmSystemPromptInput.value = llmSystemPrompt;

  await loadHistory();
}

targetLanguageInput.addEventListener("change", async () => {
  await persistSettings({
    statusMessage: "Target language saved."
  });
});

autoTranslateSelectionInput.addEventListener("change", async () => {
  await persistSettings({
    statusMessage: autoTranslateSelectionInput.checked
      ? "Auto translate enabled."
      : "Auto translate disabled."
  });
});

useGoogleInput.addEventListener("change", async () => {
  await persistSettings({
    statusMessage: useGoogleInput.checked
      ? "Google provider enabled."
      : "Google provider disabled."
  });
});

useDeeplInput.addEventListener("change", async () => {
  await persistSettings({
    statusMessage: useDeeplInput.checked
      ? "DeepL provider enabled."
      : "DeepL provider disabled."
  });
});

googleApiKeyInput.addEventListener("change", async () => {
  await persistSettings({
    statusMessage: "Google API key saved."
  });
});

deeplApiKeyInput.addEventListener("change", async () => {
  await loadTargetLanguageOptions({
    deeplApiKey: deeplApiKeyInput.value.trim(),
    selectedLanguage: targetLanguageInput.value,
    selectedLabel: targetLanguageInput.selectedOptions[0]?.textContent || ""
  });
  await persistSettings({
    statusMessage: "DeepL API key saved."
  });
});

useLlmInput.addEventListener("change", async () => {
  const accessNote = useLlmInput.checked ? await describeLlmHostAccess() : "";

  await persistSettings({
    statusMessage: useLlmInput.checked
      ? `LLM provider enabled.${accessNote}`
      : "LLM provider disabled."
  });
});

llmBaseUrlInput.addEventListener("change", async () => {
  const accessNote = await describeLlmHostAccess();

  await persistSettings({
    statusMessage: `LLM base URL saved.${accessNote}`
  });
});

for (const [input, label] of [
  [llmApiKeyInput, "LLM API token"],
  [llmModelInput, "LLM model"],
  [llmSystemPromptInput, "LLM system prompt"]
]) {
  input.addEventListener("change", async () => {
    await persistSettings({
      statusMessage: `${label} saved.`
    });
  });
}

// Chrome only lets the extension call an arbitrary LLM host after the user
// grants access to that origin, and the prompt needs a user gesture.
async function ensureLlmHostAccess() {
  const baseUrl = llmBaseUrlInput.value.trim();

  if (!baseUrl) {
    return true;
  }

  let origin;

  try {
    origin = new URL(baseUrl).origin;
  } catch (_error) {
    return true;
  }

  const permission = { origins: [`${origin}/*`] };

  if (await chrome.permissions.contains(permission)) {
    return true;
  }

  return chrome.permissions.request(permission);
}

async function describeLlmHostAccess() {
  const granted = await ensureLlmHostAccess().catch(() => false);

  return granted ? "" : " Press Test to grant Chrome access to this host.";
}

for (const container of document.querySelectorAll(".provider-test")) {
  setupProviderTest(container);
}

function setupProviderTest(container) {
  const provider = container.dataset.provider;
  const row = document.createElement("div");
  const input = document.createElement("input");
  const button = document.createElement("button");
  const result = document.createElement("p");

  row.className = "provider-test-row";
  input.type = "text";
  input.value = "Hello, world!";
  input.setAttribute("aria-label", "Test phrase");
  button.type = "button";
  button.className = "ghost-button";
  button.textContent = "Test";
  result.className = "provider-test-result";
  result.hidden = true;

  const showResult = (text, isError) => {
    result.textContent = text;
    result.classList.toggle("is-error", isError);
    result.hidden = false;
  };

  const runTest = async () => {
    button.disabled = true;

    try {
      // Must come first: the permission prompt needs the click gesture.
      if (provider === "llm" && !(await ensureLlmHostAccess())) {
        showResult("Chrome was not given access to the LLM host.", true);
        return;
      }

      await persistSettings({ statusMessage: "" });
      showResult("Testing…", false);

      const response = await chrome.runtime.sendMessage({
        type: "TEST_PROVIDER",
        provider,
        text: input.value
      });

      showResult(
        response?.ok
          ? response.translatedText
          : response?.error || "Provider test failed.",
        !response?.ok
      );
    } catch (error) {
      showResult(error.message || "Provider test failed.", true);
    } finally {
      button.disabled = false;
    }
  };

  button.addEventListener("click", runTest);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      runTest();
    }
  });

  row.append(input, button);
  container.append(row, result);
}

async function persistSettings({ statusMessage = "Settings saved." } = {}) {
  const enabledProviders = [];
  const targetLanguage = normalizeTargetLanguage(
    targetLanguageInput.value || "EN-US"
  );
  const targetLanguageLabel =
    targetLanguageInput.selectedOptions[0]?.textContent || targetLanguage;

  if (useGoogleInput.checked) {
    enabledProviders.push("google");
  }

  if (useDeeplInput.checked) {
    enabledProviders.push("deepl");
  }

  if (useLlmInput.checked) {
    enabledProviders.push("llm");
  }

  await chrome.storage.sync.set({
    targetLanguage,
    targetLanguageLabel,
    enabledProviders,
    autoTranslateSelection: autoTranslateSelectionInput.checked
  });
  await chrome.storage.local.set({
    googleApiKey: googleApiKeyInput.value.trim(),
    deeplApiKey: deeplApiKeyInput.value.trim(),
    llmBaseUrl: llmBaseUrlInput.value.trim(),
    llmApiKey: llmApiKeyInput.value.trim(),
    llmModel: llmModelInput.value.trim(),
    llmSystemPrompt: llmSystemPromptInput.value.trim()
  });

  const { autoTranslateSelection = false } = await chrome.storage.sync.get([
    "autoTranslateSelection"
  ]);

  targetLanguageInput.value = targetLanguage;
  autoTranslateSelectionInput.checked = autoTranslateSelection;
  status.textContent = statusMessage;
}

clearHistoryButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({
    type: "CLEAR_TRANSLATION_HISTORY"
  });

  await loadHistory();
  status.textContent = "Translation history cleared.";
});

loadSettings().catch(() => {
  status.textContent = "Could not load saved settings.";
});

async function loadHistory() {
  const response = await chrome.runtime.sendMessage({
    type: "GET_TRANSLATION_HISTORY"
  });

  renderHistory(response?.history || []);
}

function renderHistory(history) {
  historyList.replaceChildren();

  if (!history.length) {
    const empty = document.createElement("p");

    empty.className = "history-empty";
    empty.textContent = "No translations saved yet.";
    historyList.append(empty);
    return;
  }

  for (const entry of history) {
    const item = document.createElement("article");
    const header = document.createElement("header");
    const title = document.createElement("span");
    const details = document.createElement("div");
    const link = document.createElement("a");
    const date = document.createElement("span");
    const language = document.createElement("span");
    const source = document.createElement("p");
    const results = document.createElement("div");

    item.className = "history-item";
    header.className = "history-header";
    title.className = "history-title";
    details.className = "history-details";
    link.className = "history-link";
    date.className = "history-meta";
    language.className = "history-language";
    source.className = "history-source";
    results.className = "history-results";

    title.textContent = entry.pageTitle || "Untitled page";
    link.href = entry.pageUrl || "#";
    link.textContent = formatDomain(entry.pageUrl);
    link.target = "_blank";
    link.rel = "noreferrer";
    date.textContent = formatDate(entry.createdAt);
    language.textContent = formatLanguageDirection(entry);
    source.textContent = entry.sourceText || "Unavailable";

    if (!entry.pageUrl) {
      link.removeAttribute("href");
      link.removeAttribute("target");
    }

    details.append(link, date, language);
    header.append(title, details);

    for (const result of entry.results || []) {
      results.append(renderHistoryResult(result));
    }

    item.append(header, source, results);
    historyList.append(item);
  }
}

function renderHistoryResult(result) {
  const card = document.createElement("section");
  const title = document.createElement("p");
  const badge = document.createElement("span");
  const text = document.createElement("p");

  card.className = `history-result${result.ok ? "" : " is-error"}`;
  title.className = "history-result-title";
  badge.className = "cache-badge";
  text.className = "history-result-text";

  title.textContent = providerLabels[result.provider] || result.provider;
  badge.textContent = "Cached";
  text.textContent = result.ok ? result.translatedText : result.error;

  if (result.cached) {
    title.append(" ", badge);
  }

  card.append(title, text);
  return card;
}

function formatDomain(pageUrl) {
  if (!pageUrl) {
    return "No page URL";
  }

  try {
    return new URL(pageUrl).hostname || pageUrl.replace(/^https?:\/\//, "");
  } catch (_error) {
    return pageUrl.replace(/^https?:\/\//, "").split("/")[0];
  }
}

function formatLanguageDirection(entry) {
  const successfulResult = (entry.results || []).find((result) => result.ok);
  const sourceLanguage = successfulResult?.detectedSourceLanguage || "auto";
  const targetLanguage = successfulResult?.targetLanguage || entry.targetLanguage;

  return targetLanguage
    ? `${sourceLanguage.toUpperCase()} → ${targetLanguage.toUpperCase()}`
    : "Language unavailable";
}

function formatDate(timestamp) {
  if (!timestamp) {
    return "Unknown time";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(timestamp);
}

async function loadTargetLanguageOptions({
  deeplApiKey,
  selectedLanguage,
  selectedLabel
}) {
  const languages = await fetchDeeplTargetLanguages(deeplApiKey).catch(() =>
    fallbackTargetLanguages
  );

  targetLanguageInput.replaceChildren();

  for (const { language, name } of mergeSelectedLanguage(
    languages,
    selectedLanguage,
    selectedLabel
  )) {
    const option = document.createElement("option");

    option.value = language;
    option.textContent = name;
    targetLanguageInput.append(option);
  }

  targetLanguageInput.value =
    targetLanguageInput.querySelector(`option[value="${selectedLanguage}"]`)
      ?.value || targetLanguageInput.options[0]?.value || "EN-US";
}

async function fetchDeeplTargetLanguages(apiKey) {
  if (!apiKey) {
    return fallbackTargetLanguages;
  }

  const endpoint = apiKey.endsWith(":fx")
    ? "https://api-free.deepl.com/v2/languages?type=target"
    : "https://api.deepl.com/v2/languages?type=target";
  const response = await fetch(endpoint, {
    headers: {
      Authorization: `DeepL-Auth-Key ${apiKey}`
    }
  });

  if (!response.ok) {
    throw new Error("Could not load DeepL target languages.");
  }

  const payload = await response.json();

  return payload
    .filter((item) => item?.language && item?.name)
    .map(({ language, name }) => ({ language, name }));
}

function mergeSelectedLanguage(languages, selectedLanguage, selectedLabel) {
  if (!selectedLanguage) {
    return languages;
  }

  if (languages.some(({ language }) => language === selectedLanguage)) {
    return languages;
  }

  return [
    {
      language: selectedLanguage,
      name: selectedLabel || selectedLanguage
    },
    ...languages
  ];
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
