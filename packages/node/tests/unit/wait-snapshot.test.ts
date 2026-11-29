import { describe, expect, it } from "vitest";
import { messageStatus } from "../../src/commands/messages.js";
import { fnv1a32Hex, readWaitDomSnapshot, waitTextMetadata } from "../../src/dom/wait-snapshot.js";
import type { PageLike } from "../../src/types.js";

describe("wait snapshot metadata", () => {
  it("hashes normalized text deterministically", () => {
    const metadata = waitTextMetadata("  Hello   world  ");
    expect(metadata.length).toBe("Hello world".length);
    expect(metadata.hash).toBe(fnv1a32Hex("Hello world"));
    expect(metadata.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(metadata.transient).toBe(false);
    expect(waitTextMetadata("Hello world!").hash).not.toBe(metadata.hash);
    expect(waitTextMetadata(undefined)).toEqual({ length: 0, hash: fnv1a32Hex(""), transient: false });
  });

  it("flags transient placeholder text", () => {
    expect(waitTextMetadata("Thinking...").transient).toBe(true);
    expect(waitTextMetadata("Analyzing image").transient).toBe(true);
    expect(waitTextMetadata("A finished answer.").transient).toBe(false);
  });

  it("computes the same metadata in-page as the SDK-side helper", async () => {
    const assistantText = "The   final answer\nwith two lines";
    const page = domBackedPage({
      assistantText,
      stopButtonText: "Stop generating",
      actionButtonText: "Copy response"
    });

    const snapshot = await readWaitDomSnapshot(page);

    expect(snapshot).toBeDefined();
    expect(snapshot?.turnCount).toBe(2);
    expect(snapshot?.assistantTurnCount).toBe(1);
    expect(snapshot?.latestAssistantTurnIndex).toBe(2);
    expect(snapshot?.text).toEqual(waitTextMetadata(assistantText));
    expect(snapshot?.generation.active).toBe(true);
    expect(snapshot?.generation.observed).toBe(true);
    expect(snapshot?.generation.stopped).toBe(false);
    expect(snapshot?.hasResponseActions).toBe(true);
  });

  it("keeps generation unconfirmed for transient text without a composer", async () => {
    const page = domBackedPage({
      assistantText: "Thinking...",
      actionButtonText: "Copy response"
    });

    const snapshot = await readWaitDomSnapshot(page);

    expect(snapshot?.text.transient).toBe(true);
    expect(snapshot?.text).toEqual(waitTextMetadata("Thinking..."));
    expect(snapshot?.generation.active).toBe(false);
    expect(snapshot?.generation.observed).toBe(false);
  });

  it("keeps generation unconfirmed on an empty DOM", async () => {
    const page = domBackedPage({});
    const snapshot = await readWaitDomSnapshot(page);

    expect(snapshot?.generation).toEqual({ observed: false, active: false, stopped: false, signals: [] });
    expect((await messageStatus({ page })).data).toMatchObject({
      turnCount: 0,
      assistantTurnCount: 0,
      completionState: "unknown",
      generationActive: false,
      generationObserved: false
    });
  });

  it.each(["pending", "hidden", "busy"] as const)(
    "keeps generation unconfirmed with a %s composer, older answer, and unrelated Stop",
    async composer => {
      const page = domBackedPage({
        composer,
        assistantText: "An earlier answer.",
        idleButtonText: "Send",
        actionButtonText: "Copy response",
        unrelatedButtonText: "Stop"
      });

      const snapshot = await readWaitDomSnapshot(page);

      expect(snapshot?.hasResponseActions).toBe(true);
      expect(snapshot?.generation).toEqual({ observed: false, active: false, stopped: false, signals: [] });
    }
  );

  it.each(["Send", "Start Voice"])("observes inactivity from a visible composer with %s", async idleButtonText => {
    const page = domBackedPage({ composer: "ready", idleButtonText });
    const status = await messageStatus({ page });

    expect(status.data).toMatchObject({
      turnCount: 0,
      completionState: "unknown",
      generationActive: false,
      generationObserved: true
    });
  });

  it("keeps the ordinary wait snapshot text-free and bounds the status preview in the browser", async () => {
    const assistantText = "A long response. ".repeat(10_000).trim();
    const page = domBackedPage({ assistantText });

    expect((await readWaitDomSnapshot(page))?.latestAssistantPreview).toBeUndefined();
    expect((await readWaitDomSnapshot(page, 12))?.latestAssistantPreview).toBe(assistantText.slice(0, 12));
    const bounded = await messageStatus({ page }, { maxPreviewChars: 12 });
    expect(bounded.data?.latestAssistantTextLength).toBe(assistantText.length);
    expect(bounded.data?.latestAssistantPreview).toBe("A long re...");

    const metadata = await messageStatus({ page }, { maxPreviewChars: 0 });
    expect(metadata.data?.latestAssistantTextLength).toBe(assistantText.length);
    expect(metadata.data?.latestAssistantPreview).toBeUndefined();
  });

  it("does not treat a generic cancel control as active generation", async () => {
    const page = domBackedPage({
      assistantText: "A finished answer.",
      stopButtonText: "Cancel",
      actionButtonText: "Copy response"
    });

    const snapshot = await readWaitDomSnapshot(page);

    expect(snapshot?.generation.active).toBe(false);
    expect(snapshot?.hasResponseActions).toBe(true);
  });

  it("returns undefined response actions when no conversation turn markers exist", async () => {
    const page = domBackedPage({
      assistantText: "Answer without turn testids",
      includeTurnMarkers: false
    });

    const snapshot = await readWaitDomSnapshot(page);

    expect(snapshot?.hasResponseActions).toBeUndefined();
  });
});

type FakeButton = {
  innerText: string;
  textContent: string;
  disabled: boolean;
  hidden: boolean;
  getAttribute: (name: string) => string | null;
  getBoundingClientRect: () => { width: number; height: number };
  closest: (selector: string) => unknown;
  matches: (selector: string) => boolean;
};

function fakeButton(text: string, inComposer = false): FakeButton {
  return {
    innerText: text,
    textContent: text,
    disabled: false,
    hidden: false,
    getAttribute: name => name === "aria-label" ? text : null,
    getBoundingClientRect: () => ({ width: 1, height: 1 }),
    closest: selector => inComposer && selector.includes("composer") ? {} : null,
    matches: () => false
  };
}

function fakeMessageNode(role: "user" | "assistant", text: string) {
  return {
    getAttribute: (name: string) => name === "data-message-author-role" ? role : null,
    innerText: text,
    textContent: text,
    closest: () => null
  };
}

function domBackedPage({
  assistantText,
  composer,
  idleButtonText,
  unrelatedButtonText,
  stopButtonText,
  actionButtonText,
  includeTurnMarkers = true
}: {
  assistantText?: string;
  composer?: "pending" | "hidden" | "busy" | "ready";
  idleButtonText?: string;
  unrelatedButtonText?: string;
  stopButtonText?: string;
  actionButtonText?: string;
  includeTurnMarkers?: boolean;
}): PageLike {
  const userNode = fakeMessageNode("user", "The question");
  const assistantNode = assistantText === undefined ? undefined : fakeMessageNode("assistant", assistantText);
  const idleButton = idleButtonText === undefined ? undefined : fakeButton(idleButtonText, true);
  const composerNode = {
    querySelectorAll: (selector: string) => selector === "button" && idleButton !== undefined ? [idleButton] : []
  };
  const editorNode = {
    id: composer === "pending" ? "pending-home-input" : "",
    hidden: composer === "hidden",
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 1, height: 1 }),
    closest: (selector: string) => {
      if (selector.startsWith("form")) return composerNode;
      if (composer === "busy" && selector.startsWith("[aria-busy")) return {};
      return null;
    }
  };
  const buttons: FakeButton[] = [
    ...(stopButtonText === undefined ? [] : [fakeButton(stopButtonText, true)]),
    ...(actionButtonText === undefined ? [] : [fakeButton(actionButtonText)]),
    ...(idleButton === undefined ? [] : [idleButton]),
    ...(unrelatedButtonText === undefined ? [] : [fakeButton(unrelatedButtonText)])
  ];
  const turn = {
    querySelector: (selector: string) => selector.includes("assistant") ? assistantNode ?? null : null,
    querySelectorAll: (selector: string) => selector === "button" && actionButtonText !== undefined
      ? [fakeButton(actionButtonText)]
      : []
  };

  return {
    url: () => "https://chatgpt.com/",
    evaluate: async <T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A) => {
      const previousDocument = globalThis.document;
      const previousWindow = globalThis.window;
      try {
        globalThis.document = {
          body: { innerText: "New chat Chat with ChatGPT" },
          querySelectorAll: (selector: string) => {
            if (selector === "[data-message-author-role]") {
              return assistantNode === undefined ? [] : [userNode, assistantNode];
            }
            if (selector === "button") {
              return buttons;
            }
            if (selector.includes("conversation-turn")) {
              return includeTurnMarkers && assistantNode !== undefined ? [turn] : [];
            }
            if (selector.startsWith("main textarea")) {
              return composer === undefined ? [] : [editorNode];
            }
            return [];
          }
        } as unknown as Document;
        globalThis.window = {
          getComputedStyle: () => ({ display: "block", opacity: "1", visibility: "visible" })
        } as unknown as Window & typeof globalThis;
        return await fn(arg as A);
      } finally {
        globalThis.document = previousDocument;
        globalThis.window = previousWindow;
      }
    }
  };
}
