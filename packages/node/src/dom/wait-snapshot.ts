import type { PageLike } from "../types.js";
import type { AssistantGenerationState } from "./generation-state.js";
import { localeLabels } from "./locale-labels.js";
import { isTransientAssistantText } from "./messages.js";
import { normalizeWhitespace } from "./visible-text.js";

/**
 * One-evaluate DOM snapshot for the messages.wait polling loop.
 *
 * The previous loop ran four separate DOM probes per poll and transferred the entire
 * latest assistant text across the browser bridge every iteration, even though the loop
 * only needs change detection until completion. This snapshot returns fixed-size text
 * metadata (normalized length + hash + transient flag) plus generation state and
 * response-action evidence in a single round trip, sampled atomically from the same DOM
 * instant. Wait fetches the full text once, at loop exit. Status can request a bounded
 * preview from the same sample.
 */
export type WaitDomSnapshot = {
  turnCount: number;
  assistantTurnCount: number;
  latestAssistantTurnIndex?: number;
  text: WaitTextMetadata;
  /** Observation requires a visible lifecycle signal or a usable idle composer. */
  generation: AssistantGenerationState;
  latestAssistantPreview?: string;
  /** undefined means no conversation-turn markers were found; callers fall back to the copy-button locator. */
  hasResponseActions?: boolean;
};

export type WaitTextMetadata = {
  /** Length of the whitespace-normalized latest assistant text. */
  length: number;
  /** FNV-1a 32-bit hash (hex) of the whitespace-normalized latest assistant text. */
  hash: string;
  /** Whether the text is a transient placeholder such as "Thinking". */
  transient: boolean;
};

/**
 * SDK-side twin of the in-page metadata computation. The transient check delegates to
 * dom/messages.ts isTransientAssistantText — the ground truth used by isResponseComplete —
 * so only the in-page copy below is a true duplicate. The evaluate callback inlines the
 * same normalization, hash, and transient rules because serialized callbacks cannot close
 * over imports; `wait-snapshot.test.ts` pins the in-page copy to this helper (and thereby,
 * transitively, to the ground truth).
 */
export function waitTextMetadata(rawText: string | undefined): WaitTextMetadata {
  const normalized = normalizeWhitespace(rawText ?? "");
  return {
    length: normalized.length,
    hash: fnv1a32Hex(normalized),
    transient: isTransientAssistantText(normalized)
  };
}

export function fnv1a32Hex(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export async function readWaitDomSnapshot(page: PageLike, maxPreviewChars = 0): Promise<WaitDomSnapshot | undefined> {
  if (typeof page.evaluate !== "function") {
    return undefined;
  }

  return page.evaluate((args: {
    transient: string[];
    stop: string[];
    stopped: string[];
    send: string[];
    actions: string[];
    maxPreviewChars: number;
  }) => {
    const __combinedWaitSnapshot = true;
    void __combinedWaitSnapshot;
    const normalizeWs = (value: string) => value.replace(/\s+/g, " ").trim();
    const normalizeLower = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

    // --- Progress: turn counts and latest assistant text metadata (no text transfer) ---
    const legacy = Array.from(document.querySelectorAll("[data-message-author-role]"));
    const nodes = legacy.length > 0 ? legacy : Array.from(document.querySelectorAll(
      "main [data-chatgpt-search-unit-key][data-chatgpt-search-message-ids]"
    )).filter(node => /:(?:user|assistant)$/.test(node.getAttribute("data-chatgpt-search-unit-key") ?? ""));
    const assistantNodes = nodes.filter(node => (node.getAttribute("data-message-author-role")
      ?? node.getAttribute("data-chatgpt-search-unit-key")?.split(":").at(-1)) === "assistant");
    const latestAssistant = assistantNodes.at(-1) as HTMLElement | undefined;
    const latestAssistantTurnIndex = latestAssistant === undefined ? undefined : nodes.indexOf(latestAssistant) + 1;
    const content = latestAssistant?.querySelector?.('[data-markdown-text-style="assistant-message"]');
    const normalizedText = normalizeWs((content as HTMLElement | null)?.innerText || content?.textContent
      || (latestAssistant?.innerText ?? latestAssistant?.textContent ?? "")
        .replace(latestAssistant?.querySelector?.('[data-conversation-role="assistant"]')?.textContent ?? "", ""));

    let hash = 0x811c9dc5;
    for (let index = 0; index < normalizedText.length; index += 1) {
      hash ^= normalizedText.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    const textHash = (hash >>> 0).toString(16).padStart(8, "0");

    const trimmedForTransient = normalizedText.replace(/[.。…]+$/g, "").trim().toLowerCase();
    const transient = args.transient.some(phrase => trimmedForTransient === phrase.toLowerCase())
      || /^analyzing (?:the )?images?$/.test(trimmedForTransient)
      || /^processing (?:the )?images?$/.test(trimmedForTransient)
      || /^reading (?:the )?images?$/.test(trimmedForTransient);

    // --- Generation state: mirrors dom/generation-state.ts readAssistantGenerationState ---
    const isVisible = (element: HTMLElement) => {
      if (element.hidden || element.closest("[hidden], [inert], [aria-hidden='true']") !== null) {
        return false;
      }
      const style = window.getComputedStyle(element);
      if (style.display === "none"
        || style.visibility === "hidden"
        || style.opacity === "0"
        || style.pointerEvents === "none") {
        return false;
      }
      const rect = element.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };
    const elementValues = (element: HTMLElement) => [
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      element.innerText,
      element.textContent
    ].map(normalizeLower).filter(Boolean);
    const matchingLabels = (element: HTMLElement, phrases: string[]) => {
      const values = elementValues(element);
      return phrases.filter(phrase => values.includes(normalizeLower(phrase)));
    };
    const isScopedStopControl = (button: HTMLButtonElement) => {
      if (button.matches("[data-testid='stop-button'], [data-testid*='stop' i]")) return true;
      if (button.closest("[data-testid*='composer' i], [aria-label*='composer' i]") !== null) return true;
      const form = button.closest("form");
      return form != null && form.querySelector("textarea, [contenteditable='true'], [role='textbox']") !== null;
    };
    const enabled = (element: HTMLElement) =>
      !(element as HTMLButtonElement).disabled && element.getAttribute("aria-disabled") !== "true";
    const visibleStopButtons = Array.from(document.querySelectorAll("button"))
      .filter(button => isScopedStopControl(button)
        && enabled(button)
        && isVisible(button)
        && matchingLabels(button, args.send).length === 0
        && matchingLabels(button, args.stop).length > 0);
    const activeSignals = [...new Set(visibleStopButtons.flatMap(button => matchingLabels(button, args.stop)))];
    const latestAssistantTurn = latestAssistant?.closest("[data-testid^='conversation-turn']")
      ?? Array.from(document.querySelectorAll("[data-testid^='conversation-turn']")).at(-1)
      ?? (latestAssistant?.hasAttribute?.("data-chatgpt-search-unit-key") === true ? latestAssistant : undefined);
    const stoppedSignals = latestAssistantTurn === undefined
      ? []
      : [...new Set(Array.from(latestAssistantTurn.querySelectorAll<HTMLElement>(
          "button, [role='status'], [aria-label], [title], p, span, div"
        ))
          .filter(element => isVisible(element))
          .flatMap(element => matchingLabels(element, args.stopped)))];
    const hasIdleComposer = () => {
      const editors = Array.from(document.querySelectorAll<HTMLElement>(
        "main textarea:not([readonly]), main [contenteditable='true']"
      )).filter(editor => editor.id !== "pending-home-input"
        && enabled(editor)
        && editor.closest("[aria-busy='true'], [aria-disabled='true'], [aria-readonly='true'], [role='dialog'], [data-message-author-role], [data-chatgpt-search-unit-key]") === null
        && isVisible(editor));
      if (editors.length !== 1) return false;
      const editor = editors[0]!;
      const composer = editor.closest("form") ?? editor.closest("[data-testid*='composer' i], [aria-label*='composer' i]");
      if (composer === null) return false;
      return Array.from(composer.querySelectorAll("button")).some(button => enabled(button)
        && matchingLabels(button, args.stop).length === 0
        && (matchingLabels(button, args.send).length > 0 || normalizeLower(button.getAttribute("aria-label")) === "start voice")
        && isVisible(button));
    };
    const active = activeSignals.length > 0;
    const stopped = stoppedSignals.length > 0;
    const generation = {
      observed: active || stopped || hasIdleComposer(),
      active,
      stopped,
      signals: [...new Set([...activeSignals, ...stoppedSignals])].slice(0, 5)
    };

    // --- Response actions: mirrors dom/generation-state.ts latestAssistantTurnHasResponseActions ---
    const turns = Array.from(document.querySelectorAll("[data-testid^='conversation-turn']"));
    let hasResponseActions: boolean | undefined;
    if (turns.length === 0) {
      if (latestAssistant?.hasAttribute?.("data-chatgpt-search-unit-key") === true) {
        hasResponseActions = false;
        let owner: Element | null = latestAssistant;
        for (let depth = 0; owner !== null && depth < 6 && owner.tagName !== "MAIN"; depth += 1, owner = owner.parentElement) {
          const assistants: Element[] = Array.from(owner.querySelectorAll('[data-chatgpt-search-unit-key$=":assistant"][data-chatgpt-search-message-ids]'));
          if (owner !== latestAssistant && (assistants.length !== 1 || assistants[0] !== latestAssistant)) break;
          if (Array.from(owner.querySelectorAll("button")).some(button =>
            args.actions.some(phrase => [button.getAttribute("aria-label"), button.getAttribute("title"), button.textContent]
              .some(value => (value ?? "").trim().toLowerCase() === phrase.trim().toLowerCase())))) {
            hasResponseActions = true;
            break;
          }
        }
      }
    } else {
      const latestTurn = [...turns].reverse().find(turn =>
        turn.querySelector("[data-message-author-role='assistant']") !== null
      ) as HTMLElement | undefined;
      if (latestTurn === undefined) {
        hasResponseActions = false;
      } else {
        const actionText = Array.from(latestTurn.querySelectorAll("button"))
          .map(button => [
            button.innerText,
            button.textContent,
            button.getAttribute("aria-label"),
            button.getAttribute("title")
          ].filter(Boolean).join(" "))
          .join(" ")
          .toLowerCase();
        hasResponseActions = args.actions.some(phrase => actionText.includes(phrase.toLowerCase()));
      }
    }

    const snapshot: WaitDomSnapshot = {
      turnCount: nodes.length,
      assistantTurnCount: assistantNodes.length,
      text: { length: normalizedText.length, hash: textHash, transient },
      generation
    };
    if (latestAssistantTurnIndex !== undefined) snapshot.latestAssistantTurnIndex = latestAssistantTurnIndex;
    if (hasResponseActions !== undefined) snapshot.hasResponseActions = hasResponseActions;
    if (args.maxPreviewChars > 0 && normalizedText.length > 0) {
      snapshot.latestAssistantPreview = normalizedText.slice(0, args.maxPreviewChars);
    }
    return snapshot;
  }, {
    transient: [...localeLabels.transientAssistant],
    stop: [...localeLabels.stopControl],
    stopped: [...localeLabels.stoppedAssistant],
    send: [...localeLabels.sendButton],
    actions: [...localeLabels.responseActions],
    maxPreviewChars
  });
}
