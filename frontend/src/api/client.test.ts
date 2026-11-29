import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, setUnauthorizedHandler, streamMessage } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(() => {});
});

describe("API client", () => {
  it("submits login credentials as URL-encoded form data", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: "test-token", token_type: "bearer" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.login("person@example.com", "password123")).resolves.toEqual({
      access_token: "test-token",
      token_type: "bearer",
    });

    const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(options.body).toBeInstanceOf(URLSearchParams);
    expect((options.body as URLSearchParams).get("username")).toBe("person@example.com");
    expect((options.body as URLSearchParams).get("password")).toBe("password123");
  });

  it("preserves API validation details and request IDs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({
          detail: "Invalid request",
          errors: [{ field: "content", code: "too_long" }],
        }), {
          status: 422,
          headers: { "Content-Type": "application/json", "X-Request-ID": "req-123" },
        }),
      ),
    );

    await expect(api.conversations("token")).rejects.toMatchObject({
      message: "Invalid request",
      status: 422,
      requestId: "req-123",
      fields: [{ field: "content", code: "too_long" }],
    } satisfies Partial<ApiError>);
  });

  it("parses SSE events split across arbitrary network chunks", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      "event: token\ndata: {\"te",
      "xt\":\"hello\"}\n\nevent: done\ndata: {\"id\":\"message-1\"}\n\n",
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    const events: [string, Record<string, unknown>][] = [];

    await streamMessage(
      "token",
      "conversation-1",
      { content: "Hi", use_documents: false, use_agent: false, document_ids: null },
      new AbortController().signal,
      (name, data) => events.push([name, data]),
    );

    expect(events).toEqual([
      ["token", { text: "hello" }],
      ["done", { id: "message-1" }],
    ]);
  });
});
