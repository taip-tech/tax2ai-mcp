// Supabase REST(PostgREST) 호출 도우미: 사용자 토큰 + 공개 키로 RLS를 통과한다.
// 오류는 PostgREST JSON의 한국어 message를 그대로 살려 TeamError로 던진다.

import type { SignedInUser } from "./caller.js";

export class TeamError extends Error {
  constructor(
    message: string,
    /** PostgreSQL 오류 코드 (예: 23505 중복) */
    readonly code?: string,
  ) {
    super(message);
  }
}

export class SupaRest {
  constructor(
    private readonly baseUrl: string,
    private readonly anonKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private headers(user: SignedInUser, prefer?: string): Record<string, string> {
    const h: Record<string, string> = { apikey: this.anonKey, Authorization: `Bearer ${user.token}`, "Content-Type": "application/json" };
    if (prefer) h.Prefer = prefer;
    return h;
  }

  private async send<T>(user: SignedInUser, path: string, init: { method?: string; body?: unknown; prefer?: string; timeoutMs?: number } = {}): Promise<T> {
    const r = await this.fetcher(`${this.baseUrl}/rest/v1/${path}`, {
      method: init.method ?? "GET",
      headers: this.headers(user, init.prefer),
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
    });
    const raw = await r.text();
    if (!r.ok) {
      let message = raw.slice(0, 160);
      let code: string | undefined;
      try {
        const j = JSON.parse(raw) as { message?: string; code?: string };
        if (j.message) message = j.message;
        code = j.code;
      } catch {
        // JSON이 아니면 본문 앞부분을 그대로 쓴다
      }
      throw new TeamError(`${message || `저장소 응답 ${r.status}`}`, code);
    }
    return (raw ? JSON.parse(raw) : undefined) as T;
  }

  get<T>(user: SignedInUser, path: string, timeoutMs?: number): Promise<T> {
    return this.send<T>(user, path, { timeoutMs });
  }

  post<T>(user: SignedInUser, path: string, body: unknown, prefer?: string): Promise<T> {
    return this.send<T>(user, path, { method: "POST", body, prefer });
  }

  patch<T>(user: SignedInUser, path: string, body: unknown, prefer = "return=representation"): Promise<T> {
    return this.send<T>(user, path, { method: "PATCH", body, prefer });
  }

  rpc<T>(user: SignedInUser, name: string, args: Record<string, unknown>): Promise<T> {
    return this.send<T>(user, `rpc/${name}`, { method: "POST", body: args });
  }
}
