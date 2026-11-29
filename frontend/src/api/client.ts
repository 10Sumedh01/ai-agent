import type {
  AgentTool,
  ChatRequest,
  Conversation,
  ConversationDetail,
  DocumentRecord,
  Message,
  TokenResponse,
  User,
} from "../types";

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "http://localhost:8000").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly requestId?: string,
    public readonly fields?: { field: string; code: string }[],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let unauthorizedHandler: (() => void) | undefined;

export function setUnauthorizedHandler(handler: () => void) {
  unauthorizedHandler = handler;
}

async function errorFromResponse(response: Response): Promise<ApiError> {
  let message = `Request failed (${response.status})`;
  let fields: { field: string; code: string }[] | undefined;
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "detail" in body) {
      const record = body as Record<string, unknown>;
      const detail = record.detail;
      if (typeof detail === "string") message = detail;
      else if (detail && typeof detail === "object" && "message" in detail && typeof detail.message === "string") {
        message = detail.message;
      }
      if (Array.isArray(record.errors)) {
        fields = record.errors.filter(
          (item: unknown): item is { field: string; code: string } =>
            !!item &&
            typeof item === "object" &&
            "field" in item &&
            "code" in item &&
            typeof item.field === "string" &&
            typeof item.code === "string",
        );
      }
    }
  } catch {
    message = response.statusText || message;
  }
  const requestId = response.headers.get("X-Request-ID") ?? undefined;
  return new ApiError(message, response.status, requestId, fields);
}

async function request<T>(
  path: string,
  options: { token?: string; method?: string; body?: BodyInit; json?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const headers = new Headers();
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  let body = options.body;
  if (options.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.json);
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body,
    signal: options.signal,
  });
  if (!response.ok) {
    const error = await errorFromResponse(response);
    if (response.status === 401) unauthorizedHandler?.();
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  register(email: string, password: string) {
    return request<User | TokenResponse>("/auth/register", {
      method: "POST",
      json: { email, password },
    });
  },
  login(email: string, password: string) {
    const body = new URLSearchParams({ username: email, password });
    return request<TokenResponse>("/auth/login", {
      method: "POST",
      body,
    });
  },
  me(token: string) {
    return request<User>("/auth/me", { token });
  },
  logout(token: string) {
    return request<{ message: string }>("/auth/logout", { method: "POST", token });
  },
  conversations(token: string, offset = 0) {
    return request<Conversation[]>(`/conversations?limit=50&offset=${offset}`, { token });
  },
  conversation(token: string, id: string) {
    return request<ConversationDetail>(`/conversations/${id}`, { token });
  },
  createConversation(token: string) {
    return request<Conversation>("/conversations", {
      method: "POST",
      token,
      json: { title: "New chat" },
    });
  },
  renameConversation(token: string, id: string, title: string) {
    return request<Conversation>(`/conversations/${id}`, {
      method: "PATCH",
      token,
      json: { title },
    });
  },
  deleteConversation(token: string, id: string) {
    return request<void>(`/conversations/${id}`, { method: "DELETE", token });
  },
  sendMessage(token: string, id: string, payload: ChatRequest, signal?: AbortSignal) {
    return request<Message>(`/conversations/${id}/messages`, {
      method: "POST",
      token,
      json: payload,
      signal,
    });
  },
  documents(token: string, offset = 0) {
    return request<DocumentRecord[]>(`/documents?limit=50&offset=${offset}`, { token });
  },
  uploadDocument(token: string, file: File) {
    const body = new FormData();
    body.append("file", file);
    return request<DocumentRecord>("/documents", { method: "POST", token, body });
  },
  retryDocument(token: string, id: string) {
    return request<DocumentRecord>(`/documents/${id}/retry`, { method: "POST", token });
  },
  deleteDocument(token: string, id: string) {
    return request<void>(`/documents/${id}`, { method: "DELETE", token });
  },
  tools(token: string) {
    return request<AgentTool[]>("/agents/tools", { token });
  },
};

export async function streamMessage(
  token: string,
  conversationId: string,
  payload: ChatRequest,
  signal: AbortSignal,
  onEvent: (event: string, data: Record<string, unknown>) => void,
) {
  const response = await fetch(`${API_BASE_URL}/conversations/${conversationId}/messages/stream`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) {
    const error = await errorFromResponse(response);
    if (response.status === 401) unauthorizedHandler?.();
    throw error;
  }
  if (!response.body) throw new ApiError("Streaming is not supported by this browser.", response.status);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length) {
      try {
        const data: unknown = JSON.parse(dataLines.join("\n"));
        if (data && typeof data === "object") onEvent(eventName, data as Record<string, unknown>);
      } catch {
        onEvent("error", { detail: "The server sent an unreadable streaming response." });
      }
    }
    eventName = "message";
    dataLines = [];
  };

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
    let separator = buffer.indexOf("\n\n");
    while (separator !== -1) {
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      dispatch();
      separator = buffer.indexOf("\n\n");
    }
    if (done) break;
  }
  if (buffer.trim()) {
    for (const line of buffer.split("\n")) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    dispatch();
  }
}
