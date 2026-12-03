// 세무사 소개 페이지 저장소 (advisor_pages). 로그인 사용자 본인 행만 RLS로 읽고 쓴다.

import type { Settings } from "../config.js";
import type { AdvisorData, AdvisorTheme } from "./advisorPage.js";
import { currentUser } from "./caller.js";
import { ProfileUnavailable } from "./profile.js";
import { SupaRest, TeamError } from "./rest.js";

export interface AdvisorRow {
  slug?: string | null;
  published: boolean;
  theme?: AdvisorTheme | null;
  data: AdvisorData;
  photo_path?: string | null;
}

export class SlugTaken extends Error {}

export interface AdvisorStore {
  load(): Promise<AdvisorRow | undefined>;
  save(row: AdvisorRow): Promise<void>;
}

const LOGIN_NEEDED =
  "로그인 정보가 없어 소개 페이지를 만들 수 없습니다. TAX2 회원 기능이므로 주소에서 ?oc= 를 뺀 https://mcp.tax2.ai/mcp 로 연결해 로그인하거나, https://tax2.ai/mypage/intro 에서 만들어 주세요.";

class RemoteAdvisorStore implements AdvisorStore {
  constructor(private readonly rest: SupaRest) {}

  private user() {
    const u = currentUser();
    if (!u) throw new ProfileUnavailable(LOGIN_NEEDED);
    return u;
  }

  async load(): Promise<AdvisorRow | undefined> {
    const u = this.user();
    const rows = await this.rest.get<AdvisorRow[]>(u, `advisor_pages?select=slug,published,theme,data,photo_path&user_id=eq.${encodeURIComponent(u.userId)}`);
    const r = rows[0];
    return r ? { ...r, data: r.data ?? {} } : undefined;
  }

  async save(row: AdvisorRow): Promise<void> {
    const u = this.user();
    try {
      await this.rest.post(
        u,
        "advisor_pages?on_conflict=user_id",
        { user_id: u.userId, slug: row.slug || null, published: row.published, theme: row.theme ?? "classic", data: row.data, updated_at: new Date().toISOString() },
        "resolution=merge-duplicates,return=minimal",
      );
    } catch (err) {
      if (err instanceof TeamError && err.code === "23505") throw new SlugTaken(`'${row.slug}' 주소는 이미 다른 분이 쓰고 있습니다. 다른 주소를 골라 주세요.`);
      throw err;
    }
  }
}

class NoAdvisorStore implements AdvisorStore {
  async load(): Promise<AdvisorRow | undefined> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
  async save(): Promise<void> {
    throw new ProfileUnavailable(LOGIN_NEEDED);
  }
}

export function openAdvisorStore(cfg: Settings, remote: boolean, fetcher?: typeof fetch): AdvisorStore {
  if (remote && cfg.authMode === "oauth" && cfg.supabaseUrl && cfg.supabaseAnonKey) {
    return new RemoteAdvisorStore(new SupaRest(cfg.supabaseUrl, cfg.supabaseAnonKey, fetcher));
  }
  return new NoAdvisorStore();
}
