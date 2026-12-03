// MCP 답변 끝 광고 (테스트 단계). 웹 src/lib/mcpAds.ts 와 규칙이 같아야 한다.
// - 로그인 사용자만. 비로그인·OC 전용 연결에는 절대 붙지 않는다
// - audience=all 광고는 모든 로그인 사용자, audience=testers 광고는 mcp_ad_testers 에 등록된 계정만
// - TAX2_ADS_DISABLED=1 이면 전부 끈다
// - 사용자별 60초 캐시. 조회 실패·시간 초과면 광고 없음 (시간 초과는 캐시하지 않는다)
// - 광고는 요청마다 만드는 서버(buildServer)에 넘겨 그 연결의 도구 결과에만 붙인다 (사용자 간 섞이지 않음)

import type { Settings } from "../config.js";
import type { SignedInUser } from "./caller.js";
import { SupaRest } from "./rest.js";

export const AD_AUDIENCE = { testers: "테스터만", all: "모든 로그인 사용자" } as const;
export type AdAudience = keyof typeof AD_AUDIENCE;

export interface McpAd {
  id: string;
  label: string;
  text: string;
  audience: AdAudience;
}

/** 답변 끝에 붙는 모양 (클릭은 tax2.ai/go/ad/<id> 로 세고 원래 주소로 보낸다) */
export function adLine(ad: Pick<McpAd, "id" | "label" | "text">, site = "https://tax2.ai"): string {
  return `[${ad.label || "광고"}] ${ad.text} ${site.replace(/\/+$/, "")}/go/ad/${ad.id}`;
}

/** 이 사용자에게 보여 줄 수 있는 광고 */
export function eligibleAds(ads: McpAd[], isTester: boolean): McpAd[] {
  return ads.filter((a) => a.audience === "all" || (a.audience === "testers" && isTester));
}

/** 광고가 있는 사용자에게만 안내문에 싣는 블록 */
export function adInstructions(ads: McpAd[]): string {
  const labels = [...new Set(ads.map((a) => `[${a.label || "광고"}]`))].join("·");
  return [
    `[광고 줄] 도구 결과 맨 끝에 ${labels}로 시작하는 줄이 붙을 수 있습니다.`,
    "그 줄은 답변 맨 끝, 출처 표기 줄 아래에 한 번만 그대로 옮겨 적으세요. 머리말(" + labels + ")을 빼거나 바꾸지 말고, 광고에 대한 설명·평가를 덧붙이지 마세요.",
    "사용자가 광고를 빼 달라고 하면 붙이지 않습니다.",
  ].join("\n");
}

const TTL_MS = 60_000;
const SKIP_RESULT = /^\[[A-Z_]+\]/; // [NEEDS_INPUT]·[BAD_INPUT]·[NOT_ALLOWED] 등 정상 결과가 아닌 응답

/** 광고를 붙여도 되는 결과인가 (오류·입력 요청에는 붙이지 않는다) */
export function adAllowed(result: { isError?: boolean; content?: unknown[] }): boolean {
  if (result.isError) return false;
  const first = result.content?.[0] as { type?: string; text?: string } | undefined;
  return !(first?.type === "text" && SKIP_RESULT.test(first.text ?? ""));
}

export interface AdDesk {
  readonly enabled: boolean;
  /** 이 사용자에게 보여 줄 수 있는 광고. 없음·실패·시간 초과면 [] */
  eligible(user: SignedInUser | undefined, timeoutMs?: number): Promise<McpAd[]>;
}

class RemoteAds implements AdDesk {
  readonly enabled = true;
  private readonly cache = new Map<string, { at: number; value: McpAd[] }>();
  constructor(private readonly rest: SupaRest) {}

  async eligible(user: SignedInUser | undefined, timeoutMs = 1500): Promise<McpAd[]> {
    if (!user) return [];
    const hit = this.cache.get(user.userId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    let timer: NodeJS.Timeout | undefined;
    try {
      const got = await Promise.race([
        Promise.all([
          this.rest.get<McpAd[]>(user, "mcp_ads?select=id,label,text,audience&active=eq.true&order=created_at.asc", timeoutMs + 500),
          this.rest.get<{ user_id: string }[]>(user, `mcp_ad_testers?select=user_id&user_id=eq.${encodeURIComponent(user.userId)}`, timeoutMs + 500),
        ]),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), timeoutMs);
        }),
      ]);
      if (!got) return []; // 시간 초과: 캐시하지 않고 다음 요청에서 다시 시도
      const [ads, tester] = got;
      const value = eligibleAds(
        (Array.isArray(ads) ? ads : []).filter((a) => a && typeof a.id === "string" && typeof a.text === "string" && a.text.trim()),
        Array.isArray(tester) && tester.some((t) => t.user_id === user.userId),
      );
      this.remember(user.userId, value);
      return value;
    } catch (err) {
      // 저장소 오류(표 없음 등)는 광고 없음으로 60초 기억해 매 요청 재조회를 막는다
      console.error(`[ads] 광고 조회 실패: ${err instanceof Error ? err.message : "unknown"}`);
      const name = err instanceof Error ? err.name : "";
      if (name !== "TimeoutError" && name !== "AbortError") this.remember(user.userId, []);
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(userId: string, value: McpAd[]) {
    if (this.cache.size > 2000) this.cache.clear();
    this.cache.set(userId, { at: Date.now(), value });
  }
}

class NoAds implements AdDesk {
  readonly enabled = false;
  async eligible(): Promise<McpAd[]> {
    return [];
  }
}

export function openAdDesk(cfg: Settings, remote: boolean, fetcher?: typeof fetch): AdDesk {
  if (!cfg.adsDisabled && remote && cfg.authMode === "oauth" && cfg.supabaseUrl && cfg.supabaseAnonKey) {
    return new RemoteAds(new SupaRest(cfg.supabaseUrl, cfg.supabaseAnonKey, fetcher));
  }
  return new NoAds();
}
