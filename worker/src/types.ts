import type { PasswordHasherStub } from "./password-hasher.js";

export interface Env {
  CF_VERSION_METADATA: WorkerVersionMetadata;
  DB: D1Database;
  BATTLE_ROOMS: DurableObjectNamespace<BattleRoomStub>;
  PASSWORD_HASHERS: DurableObjectNamespace<PasswordHasherStub>;
  PASSWORD_PEPPER: string;
  IP_HASH_SALT: string;
  ALLOWED_ORIGINS: string;
  STATIC_ORIGIN: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** Optional read-only GitHub token (public repository metadata and Actions only) for release health. */
  RELEASE_STATUS_TOKEN?: string;
  /** Optional Google service-account key (JSON) with read access to the Search Console property. */
  SEARCH_CONSOLE_KEY?: string;
  /** Search Console property, e.g. "sc-domain:riddlearabia.com". */
  SEARCH_CONSOLE_PROPERTY?: string;
}

interface WorkerVersionMetadata {
  id: string;
  tag: string;
  timestamp: string;
}

export interface BattleRoomStub extends Rpc.DurableObjectBranded {
  fetch(request: Request): Promise<Response>;
}

export interface SessionUser {
  id: string;
  username: string;
  email: string | null;
  avatar: string;
  role: string;
  tokenHash: string;
  sessionCreatedAt: string;
  adminLastActiveAt: string | null;
  /** Set when the request was made with a scoped agent key instead of a browser session. */
  agentKeyId?: string;
  agentScopes?: readonly string[];
}

export interface BattleQuestion {
  id: string;
  question: { en: string; ar: string };
  answer: { en: string; ar: string };
  options: { en: string[]; ar: string[] };
  correctIndex: number;
}

export interface BattlePlayer {
  id: string;
  name: string;
  score: number;
  streak: number;
  isHost: boolean;
}

export interface BattleRoomState {
  code: string;
  category: string;
  difficulty: string;
  hostToken: string;
  players: BattlePlayer[];
  questions: BattleQuestion[];
  currentQ: number;
  phase: "lobby" | "question" | "reveal" | "finished";
  answers: Record<string, { answerIndex: number; timeMs: number }>;
  questionStartTime: number;
  deadline: number;
  createdAt: number;
}
