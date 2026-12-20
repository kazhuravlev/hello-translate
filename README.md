# Hello Translate Chrome Extension

This is a minimal Manifest V3 Chrome extension that can be loaded unpacked from source.
It now includes a settings page for a translation hotkey and target language.

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Run `task local` after every source change.
5. Select the generated folder: `dist/hello-translate-local`.

## Files

- `manifest.json`: Extension metadata and entry points.
- `Taskfile.yml`: Packaging and Chrome Web Store upload/publish automation.
- `popup.html`, `popup.css`, `popup.js`: Browser action popup UI.
- `options.html`, `options.css`, `options.js`: Extension settings UI.
- `background.js`: Background service worker.

## Current configuration

- Suggested macOS hotkey: `Command+Shift+9`
- Translate focused text field on macOS: `Command+Shift+8`
- Target languages: English (`en`) and Russian (`ru`)
- Translation providers: Google Cloud Translation Basic v2, DeepL v2, and any OpenAI-compatible LLM endpoint
- Shortcut customization page in Chrome: `chrome://extensions/shortcuts`

## Translation flow

1. Select text on any regular `http` or `https` page.
2. Press the configured shortcut.
3. Chrome opens the extension popup.
4. The popup reads the current selection, calls every enabled translation service, and shows one result card per provider.
5. Every run is saved to local history with source text, provider results, page title, page URL, and timestamp.

Optional mode: enable auto translate in settings to open the popup automatically after you finish a mouse selection. Translation starts only after the mouse button is released.

To translate a form field in place, focus an editable text input or textarea and press `Command+Shift+8` (`Ctrl+Shift+8` on other platforms). The extension translates the complete field value, writes the first successful provider result back into the field, and opens the popup with the result or an error.

If you reloaded the unpacked extension and test on a tab that was already open, refresh that page once first.

## Provider setup

1. Create a Google Cloud project.
2. Enable Cloud Translation Basic v2.
3. Create an API key.
4. Open the extension settings page and paste the key into the Google API key field.
5. If you want DeepL too, paste a DeepL API key and enable that service.

The target language is stored in `chrome.storage.sync`. The API key is stored in `chrome.storage.local`.
Translation history is stored in `chrome.storage.local` and can be reviewed or cleared from the settings page.

### LLM provider

The LLM provider calls any endpoint that speaks the OpenAI Chat Completions protocol (OpenAI, LLM gateways, Ollama, LM Studio, ...).

1. Enter the base URL (for example `https://api.openai.com/v1`), an optional API token, and the model name. The request goes to `<base URL>/chat/completions`.
2. Optionally write your own system prompt. The selected text is sent as the user message, so the prompt decides what happens to it; it does not have to be a translation. `{{target_language}}` is replaced with the target language from the settings; a prompt without it ignores the target language.
3. Press **Test**. Chrome asks for access to the LLM host the first time.

Every provider section has a **Test** button that runs the provider on a test phrase without touching the cache or history.

Some local servers reject requests from browser extensions by default. For Ollama, start it with `OLLAMA_ORIGINS=chrome-extension://*`.

DeepL note: this implementation uses direct client-side API calls because you requested that behavior. DeepL's own docs recommend not exposing API keys in client-side code.

## Next steps for Chrome Web Store

- Finalize permissions and any host access your extension needs.
- Replace `homepage_url` and listing copy with your production values.

## Automation

- `task validate`: Check manifest and required icon files.
- `task package`: Build `dist/hello-translate-<version>.zip`.
- `task webstore-upload`: Upload the packaged zip to an existing Chrome Web Store item.
- `task webstore-publish`: Publish the uploaded draft.
- `task webstore-deploy`: Package, upload, and publish in one command.

Required environment variables for Web Store API tasks:

- `CHROME_EXTENSION_ID`: Your Chrome Web Store extension id.
- `CHROME_WEBSTORE_TOKEN`: A valid Google OAuth or service-account access token for the Chrome Web Store API.
- `CHROME_PUBLISH_TARGET`: Optional. Defaults to `default`.
