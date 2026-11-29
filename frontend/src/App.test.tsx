import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const createdAt = "2026-01-02T03:04:05Z";
const conversation = { id: "conversation-1", title: "New chat", created_at: createdAt };

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("chat workspace", () => {
  it("explains how to fix an API network or CORS failure during sign-in", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    render(<App />);
    await user.type(screen.getByLabelText("Email address"), "learner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue to Orbit" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("FastAPI API at http://localhost:8000");
    expect(screen.getByRole("alert")).toHaveTextContent("CORS_ALLOWED_ORIGINS");
  });

  it("signs in, creates a conversation, and renders a streamed answer", async () => {
    const user = userEvent.setup();
    let conversationListRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      if (url.pathname === "/auth/login") {
        return jsonResponse({ access_token: "memory-only-token", token_type: "bearer" });
      }
      if (url.pathname === "/auth/me") {
        return jsonResponse({ id: "user-1", email: "learner@example.com" });
      }
      if (url.pathname === "/conversations" && method === "GET") {
        conversationListRequests += 1;
        return jsonResponse(conversationListRequests === 1 ? [] : [conversation]);
      }
      if (url.pathname === "/documents") return jsonResponse([]);
      if (url.pathname === "/agents/tools") return jsonResponse([]);
      if (url.pathname === "/conversations" && method === "POST") return jsonResponse(conversation, 201);
      if (url.pathname === "/conversations/conversation-1" && method === "GET") {
        return jsonResponse({
          ...conversation,
          title: "A new thought",
          messages: [
            { id: "message-1", role: "user", content: "Help me think", created_at: createdAt },
            { id: "message-2", role: "assistant", content: "A useful answer.", sources: null, created_at: createdAt },
          ],
        });
      }
      if (url.pathname.endsWith("/messages/stream")) {
        return new Response(
          "event: token\ndata: {\"text\":\"A useful answer.\"}\n\nevent: done\ndata: {\"id\":\"message-2\",\"created_at\":\"2026-01-02T03:04:05Z\"}\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      throw new Error(`Unexpected API request: ${method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.type(screen.getByLabelText("Email address"), "learner@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Continue to Orbit" }));

    expect(await screen.findByText("Good to see you, learner.")).toBeInTheDocument();
    const createButtons = screen.getAllByRole("button", { name: "New conversation" });
    await user.click(createButtons[createButtons.length - 1]);

    const composer = await screen.findByRole("textbox", { name: "Message Orbit" });
    await user.type(composer, "Help me think");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(await screen.findByText("A useful answer.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/conversations/conversation-1/messages/stream"),
      expect.objectContaining({ method: "POST" }),
    );
    await waitFor(() => expect(screen.getByText("A new thought")).toBeInTheDocument());
  });
});
