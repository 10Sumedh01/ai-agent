export interface User {
  id: string;
  email: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
}

export interface Source {
  index: number;
  kind: "document" | "web";
  document_id?: string | null;
  filename?: string | null;
  page?: number | null;
  chunk_index?: number | null;
  score: number;
  snippet: string;
  url?: string | null;
  title?: string | null;
}

export interface Message {
  id: string;
  role: string;
  content: string;
  sources?: Source[] | null;
  created_at: string;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

export interface DocumentRecord {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  status: "processing" | "ready" | "failed" | "deleting" | string;
  chunk_count: number;
  error: string | null;
  created_at: string;
}

export interface AgentTool {
  name: string;
  available: boolean;
  request_flag: string | null;
  reason: string | null;
}

export interface ChatRequest {
  content: string;
  use_documents: boolean;
  use_agent: boolean;
  document_ids: string[] | null;
}
