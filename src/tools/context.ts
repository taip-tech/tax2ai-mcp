import type { Settings } from "../config.js";
import { LawgoClient } from "../lawgo/client.js";
import { GuidanceDesk } from "../lawgo/guidance.js";
import { RulingDesk } from "../lawgo/rulings.js";
import { StatuteDesk } from "../lawgo/statutes.js";
import { openProfileStore, type ProfileStore } from "../office/profile.js";
import { openAdvisorStore, type AdvisorStore } from "../office/advisorStore.js";
import { openOfficeTeam, type OfficeTeam } from "../office/team.js";
import { openAdDesk, type AdDesk } from "../office/ads.js";
import { openCommunity, type CommunityStore } from "../office/community.js";
import { Classroom } from "../learn/classroom.js";
import { FxDesk } from "../fx/smbs.js";
import { RealtyDesk } from "../realty/realtyprice.js";

export interface Desks {
  cfg: Settings;
  api: LawgoClient;
  statutes: StatuteDesk;
  rulings: RulingDesk;
  guidance: GuidanceDesk;
  profiles: ProfileStore;
  /** 우리 사무소(팀). 로그인 원격 모드에서만 동작 */
  team: OfficeTeam;
  /** 세무사 소개 페이지 */
  advisor: AdvisorStore;
  /** 답변 끝 광고(테스트). 로그인 원격 모드에서만 */
  ads: AdDesk;
  /** 기능개선 요청·사용 사례 공유. 로그인 원격 모드에서만 */
  community: CommunityStore;
  classroom: Classroom;
  fx: FxDesk;
  realty: RealtyDesk;
}

/** remote=true: HTTP 서버(로그인 사용자별 저장), false: 로컬 stdio(파일 저장) */
export function openDesks(cfg: Settings, api = new LawgoClient(cfg), remote = false, fx = new FxDesk(), realty = new RealtyDesk()): Desks {
  return {
    cfg,
    api,
    statutes: new StatuteDesk(api),
    rulings: new RulingDesk(api),
    guidance: new GuidanceDesk(api),
    profiles: openProfileStore(cfg, remote),
    team: openOfficeTeam(cfg, remote),
    advisor: openAdvisorStore(cfg, remote),
    ads: openAdDesk(cfg, remote),
    community: openCommunity(cfg, remote),
    classroom: new Classroom(cfg.brandUrl.replace(/\/+$/, ""), remote && cfg.authMode === "oauth" ? cfg.supabaseUrl : "", cfg.supabaseAnonKey),
    fx,
    realty,
  };
}

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
export const OFFLINE = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
