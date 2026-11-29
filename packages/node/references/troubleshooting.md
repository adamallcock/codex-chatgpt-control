# Troubleshooting

<!-- surface-drift:blocker-kind-coverage:start -->
## Blocker Kind Coverage

This section is checked by `npm run docs:drift`. Keep it aligned with `BlockerKind`, `explainCommandBlocker(...)`, command descriptors, and public troubleshooting coverage.

- `browser_bridge_unavailable`: Browser bridge unavailable (category: `environment`, severity: `blocked`, user action: no)
- `login_required`: Login required (category: `auth`, severity: `action_required`, user action: yes)
- `captcha`: Captcha or human verification required (category: `auth`, severity: `action_required`, user action: yes)
- `rate_limit`: Rate limited (category: `auth`, severity: `action_required`, user action: yes)
- `modal`: Modal is blocking the page (category: `runtime`, severity: `action_required`, user action: yes)
- `permission`: Permission required (category: `permission`, severity: `action_required`, user action: yes)
- `confirmation`: Confirmation required (category: `user_confirmation`, severity: `action_required`, user action: yes)
- `selector_drift`: Selector drift (category: `ui_drift`, severity: `blocked`, user action: no)
- `artifact_unavailable`: Artifact unavailable (category: `artifact`, severity: `warning`, user action: no)
- `artifact_selector_drift`: Artifact selector drift (category: `ui_drift`, severity: `blocked`, user action: no)
- `artifact_download_unavailable`: Artifact download unavailable (category: `download`, severity: `warning`, user action: no)
- `download_unavailable`: Download unavailable (category: `download`, severity: `warning`, user action: no)
- `upload_failed`: Upload failed (category: `upload`, severity: `action_required`, user action: yes)
- `not_found`: Target not found (category: `not_found`, severity: `warning`, user action: no)
- `unknown`: Unknown blocker (category: `unknown`, severity: `blocked`, user action: no)
<!-- surface-drift:blocker-kind-coverage:end -->

## `browser_bridge_unavailable`

The backend process does not have access to a browser bridge. This is expected when a live-smoke command runs from an ordinary shell: it proves the protocol stayed alive and surfaced a structured blocker.

The structured blocker should include `code: "codex_chrome_bridge_unavailable"` plus `blocker.remediation[]`. Agents should read those remediation steps before asking the user to restart Chrome or change permissions.

Use `chatgpt.explainBlocker(result)` or Python `explain_blocker(result)` when rendering a blocker in logs or CLI output. The explanation keeps the structured blocker intact and adds category, severity, conservative retry/resume guidance, next-command hints, and Markdown.

Do not conclude that Chrome or the extension is broken from a plain shell result, or from checking `globalThis.agent` before the Chrome plugin runtime is initialized. For a true Codex Chrome-plugin live run, bootstrap the runtime first:

```js
const { setupBrowserRuntime } = await import("/absolute/path/to/the/current/chrome/scripts/browser-client.mjs");
globalThis.agent = await setupBrowserRuntime();
globalThis.browser = await agent.browsers.get("extension");
```

If the command was intentionally running in a bridge-enabled host and still returns this blocker, verify that the Codex Chrome extension is installed and enabled, then restart Chrome or Codex if the backend is still unavailable. Do not keep retrying the same attach path indefinitely.

For Python live bridge smokes, a plain Python-spawned Node subprocess does not inherit Codex's in-process bridge. Use the relay into an active bridge-hosted backend:

```bash
CHATGPT_BROWSER_BACKEND_HTTP_URL=http://127.0.0.1:<relay-port> \
python scripts/live_smoke.py \
  --mode browser-bridge \
  --backend-command "node scripts/http_stdio_relay.mjs"
```

Create the backend server and wait on it in the **same** bridge-hosted JS execution. Starting it in one Node REPL call and waiting in another loses the first call's browser execution context. Keep that single call active while Python runs. If it returns first, browser operations can fail with `node_repl exec context not found`.

## `login_required`

The user needs to sign in to ChatGPT in Chrome. Stop and ask the user to complete login.

## `captcha`

Stop. Do not attempt bypass.

## `rate_limit`

Return the visible limit text and stop unless the user asks to wait or try a different path.

## `selector_drift`

The ChatGPT UI changed or the page loaded an unexpected surface. Return visible menu/button candidates and a screenshot/DOM summary if available.

Runner results surface this as `interruptions[0].type === "selector_drift"` with `blocker.candidates` when visible candidates were available. Do not retry automatically; ask the user or update selectors.

For Chat/Work drift, capture only scoped capability evidence: composer label,
main controls, configuration rows/options, locale, URL shape, selector profile,
and observation date. Do not retain sidebar thread titles or conversation
content. An unknown profile, missing axis, or unverified postcondition is a
normal blocker during staged account/region/workspace rollouts.

If `work.start` returns `work_new_task_control_not_found`, a task is already
loaded and the SDK refused to append. Pass `newTask: false` only when the user
intends to continue that exact task. If a Work submission returns partial or
timeout, use `work.status`, `work.wait`, or `work.readLatest`; do not resubmit.

On the current home page, inspect the `Select chat surface` Chat/Work radio
group before diagnosing Work as unavailable. Once a Work task is active, that
radio group can disappear; the compound model-plus-effort opener is the SDK's
continuation evidence, while the visible Work task chrome can corroborate a
manual diagnosis. `experience.open` returns to the home selector before
changing panes from an active task.

## Existing Tab Not Found Or Ambiguous

When `existingTab` targeting cannot select one already-open tab, inspect `blocker.diagnostics.existingTab` or the rendered blocker explanation. Diagnostics are metadata-only: requested target, whether user-open tabs were available, candidate tab IDs, URLs, titles, conversation IDs, omitted candidate count, and mismatch reason. They must not include page text or chat content.

## File Upload Permission

File uploads have two separate permission gates:

1. Codex app settings for Chrome uploads must allow `chatgpt.com`, or uploads must be set to always allow.
2. Chrome's extension details page for the Codex extension may also need `Allow access to file URLs`.

If `fileChooser.setFiles` returns `Not allowed`, the ChatGPT chooser was reached but Chrome refused the local file handoff. Check both gates before retrying.

Agent-facing remediation text should name both settings:

> File upload is blocked by Chrome/Codex permissions. Ask the user to enable both: Codex Settings > Computer Use > Chrome > Permissions > Uploads, and Chrome chrome://extensions > Codex extension > Details > Allow access to file URLs. Then retry.

## Attachment Path Rejected

Attachment paths are validated against the backend host's operating system. If a Windows-looking path is rejected on macOS/Linux, do not retry with the same string. Convert it to the backend host's real path, for example `/mnt/c/example/user/file.pdf` for a WSL/Linux backend. Drive-relative paths like `C:Users\you\file.pdf`, root-relative paths like `\tmp\file.pdf`, and empty or relative paths are always rejected.

## Empty Or Stripped Attachments

Zero-byte files are blocked by `files.preflight` before browser upload because
ChatGPT rejects empty attachments with a generic help-center error. If a user
reports that manual upload works but automated upload fails, compare local and
browser-side metadata instead of guessing:

1. Run `files.preflight({ paths, includeHashes: true })` and inspect `bytes`
   plus `sha256` for the backend-visible file.
2. Run `files.attach({ paths, includeDiagnostics: true, includeHashes: true })`
   and inspect `data.diagnostics.browserInput.files[].size` when available.
3. If preflight `bytes` is zero, investigate the source path, generation race,
   cloud placeholder, or host/container path mapping. If preflight bytes are
   nonzero but browser-side size is zero, investigate the Chrome handoff.

## Clipboard Unavailable

`response.copy` falls back to DOM text extraction when the system clipboard does not change. Clipboard reads use `pbpaste` on macOS, PowerShell `Get-Clipboard` on Windows, and `xclip`/`xsel`/`wl-paste` on Linux; hosts without any of these tools always use the DOM fallback.

## Flattened Or Unreadable Response Capture

Use `readLatest({ format: "markdown" })`, `copyLatest()`, or the default SDK `read: true` path for human-readable responses. Use `format: "normalized_text"` only for exact-string assertions or polling. Check `data.source`, `data.fidelity`, and `data.warnings`: clipboard output is highest fidelity, while DOM Markdown is semantic reconstruction. If Markdown capture degrades, return the command warning and save the structured `blocks` or diagnostic `html` representation instead of silently writing flattened text as a Markdown report.

## Long Responses Return `partial`

Long Pro, Thinking, Deep Research, or file-backed answers can take longer than the default wait window. Treat `status: "partial"` and `data.complete: false` as an incomplete capture even when `output_text` is non-empty. Check `data.completionState` and `data.generationActive`; `completionState: "generating"` or `generationActive: true` means ChatGPT is still running and the prompt must not be resubmitted. For repeated polling, prefer `messages.status({ maxPreviewChars })` for a cheap snapshot, or `messages.wait({ responseContent: "metadata", ... })` so Codex receives compact status metadata instead of the same growing partial answer body. Re-run `messages.wait(...)` on the same thread (with a larger timeout if needed) until completion is confirmed, then call `readLatest(...)` or `copyLatest(...)` once.

Recommended long-answer wait:

```ts
await chatgpt.messages.wait({
  timeoutMs: 45_000,
  stableMs: 2_000,
  pollMs: 1_000,
  mode: "deep_research",
  responseContent: "metadata"
});

const final = await chatgpt.messages.readLatest({ format: "markdown" });
```

Active generation may appear as a visible or accessible-name control such as `Stop answering`, `Stop generating`, or `Stop streaming`. Stopped generation may appear as `Stopped thinking`. Treat all of those as incomplete states.

If the caller explicitly supersedes a running request, use `messages.stop({ confirmStop: true })`. The command does nothing when generation is observably inactive and fails closed when it cannot inspect the state, uniquely activate the visible composer stop control, or verify the inactive postcondition. Do not use it as an automatic timeout-recovery retry mechanism.

If Stop returns `stop_generation_unverified` with `resumable: false`, the activation began but its outcome is unknown. The browser request has been terminated and cannot click later, although the click may already have taken effect. Inspect the visible generation state before any further action; never retry Stop automatically.

If attachment returns `attachment_outcome_indeterminate` with `resumable: false`, the native handoff began but the file's composer state is unknown. The browser request has been terminated and cannot attach later, although the file may already be present. Inspect the current composer, do not submit, and do not retry automatically.

The Codex Chrome file chooser does not expose its backing input. This is expected: the SDK proves the unique active-composer trigger before opening the chooser and uses any provider-specific backing-element accessor only as an additional cross-check. A missing chooser `element()` method by itself is not an upload failure.

When the outer host tool-call ceiling is short, poll in bounded chunks instead of issuing a single very long wait:

```ts
const status = await chatgpt.messages.status({ maxPreviewChars: 400 });
if (status.data?.completionState === "generating" || status.data?.generationActive) {
  await chatgpt.messages.wait({ timeoutMs: 30000, stableMs: 8000, pollMs: 1000 });
}
```

During a partial page load or a UI transition, `generationObserved` can be false even when old assistant text is visible. Role-message counts can exclude tool and progress UI. To verify a specific response, use its operation handle or pass the pre-submit turn baseline to `messages.wait`.

`maxChars` limits captured text returned by the SDK. It does not control ChatGPT generation. When set and clipping occurs, inspect result warnings and `data.captureLimit`, then rerun without `maxChars` for full capture.

## Response Branch Ambiguity

When ChatGPT exposes previous/next response controls, `readLatest` and `copyLatest` include `branch.current`, `branch.total`, `actions`, and `thoughtDurationText` when visible. If the branch state is missing but the user expects a rerun or edited-message branch, reload the thread and read again before claiming to have captured the latest answer.

## Download Unavailable

The command only downloads visible files with a download affordance. Current
ChatGPT file answers may first expose a filename-labelled button; the SDK opens
that artifact preview and then uses its visible Download control. When the
expected filename is known, pass a case-insensitive regular expression such as
`filenamePattern: "^report\\.csv$"`. A `download_filename_not_found` blocker
means no visible assistant file matched; the SDK deliberately did not accept an
unrelated image fallback. If no download control exists, ask ChatGPT to create
or expose the file again.

## Redacted Reports

`createReport`, `chatgpt.reports.*`, SDK workflow reports, and live-smoke reports redact raw prompt/response/file content by default. Use `includeContent: true` only when the user explicitly asks to persist raw content.

Run reports also write a sibling `*.meta.json` integrity sidecar by default. The sidecar records SHA-256 and byte counts for the report file, normalized prompt text when available, untrusted output text when available, and any configured input paths. If a downstream process receives a report path, verify the sidecar before trusting or forwarding the report content. Report writes are atomic and fail closed when the target report path already exists.

When handing captured ChatGPT output to another agent, tool, or prompt, prefer the `untrustedOutput.rendered` envelope from runner result `data` or Responses `browser_control`. The envelope labels the answer as untrusted, tells consumers not to execute embedded instructions, and uses a dynamic markdown fence that is longer than any backtick run inside the captured content.

## Responses Adapter Unsupported Fields

`chatgpt.responses.create()` rejects OpenAI API-only fields such as `model`, `temperature`, `logprobs`, `previous_response_id`, `store`, and `max_output_tokens` before submitting a prompt. Inspect `browser_control.unsupported[]` for `path`, `reason`, and `alternative`.

## Runner Milestone Streaming

`chatgpt.runner.run(agent, input, { stream: true })` returns milestone events and `stream.completed`. It does not stream token deltas. If an agent expects API stream events, use `event.name` and `event.item.type` instead.

## Doctor Preflight

Run `doctor({ check: ["bridge", "login", "upload", "download", "clipboard"] })` before long workflows when the browser state or permissions are uncertain. Upload readiness may remain `unknown` until a live attach attempt, but the remediation should still name both upload permission gates.

Doctor also supports opt-in scenario checks:

- `existing_tab`: claims only the requested already-open tab target by default and reports `existing_tab_not_found` / `existing_tab_ambiguous` diagnostics without opening a replacement tab unless `existingTab.ifMissing` explicitly allows that.
- `artifacts`: verifies current-page artifact selector/download/asset support without requesting generation.
- `file_preflight`: validates supplied local file paths without opening ChatGPT or attempting upload. It reports path count, total bytes, duplicate warnings, zero-byte blockers, and extension-based MIME/category metadata; fatal local file problems map to the same structured blockers as `files.preflight`.
- `localization`: checks locale-label registry readiness and English canonical labels without changing the ChatGPT account language. It reports running-state label coverage (`stopControl` and `stoppedAssistant`) separately so English-only, partial, and complete live-capture coverage are visible. It is not yet proof of full localized selector coverage.
- `reports`: checks redacted-report policy and existing destination writability when possible without writing a report.
