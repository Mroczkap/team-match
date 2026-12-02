export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const TOKEN = "tts-token";

export function token() {
  return localStorage.getItem(TOKEN);
}

export function setToken(value: string | null) {
  if (value) localStorage.setItem(TOKEN, value);
  else localStorage.removeItem(TOKEN);
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const current = token();
  if (current) headers.set("Authorization", `Bearer ${current}`);
  const response = await fetch(path, { ...options, headers });
  if (response.status === 204) return null as T;
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new ApiError(response.status, data?.code ?? "ERROR", data?.error ?? "Błąd żądania", data?.details ?? null);
  }
  return data as T;
}

export type User = { id: string; username: string; role: string; displayName: string };

export type Rules = {
  groupCount: 1 | 2 | 4;
  setsFormat: 1 | 3 | 5;
  teamMatchLength: 3 | 5 | 7 | 9;
  classificationMatches: boolean;
  slotMinutes: number;
  playersPerTeam: number;
  publishPlayerNames: boolean;
  enterSetPoints: boolean;
  dayStart: string;
  stageBreakMinutes: number;
  rubberSequence: Array<{ order: number; slotABC: string; slotXYZ: string; condition: string }>;
};

export type Tournament = {
  id: string;
  name: string;
  date: string;
  status: string;
  rulesVersion: number;
  rules: Rules;
};

export type MatchSummary = {
  id: string;
  number: number;
  stage: string;
  round: number | null;
  bracketKey: string | null;
  label: string | null;
  status: string;
  version: number;
  categoryId: string;
  categoryName: string;
  groupCode: string | null;
  teamABC: { id: string; name: string | null } | null;
  teamXYZ: { id: string; name: string | null } | null;
  scoreABC: number | null;
  scoreXYZ: number | null;
  winnerTeamId: string | null;
  decisionType: string | null;
  tableId: string | null;
  tableName: string | null;
  refereeId: string | null;
  refereeName: string | null;
  scheduledAt: string | null;
  plannedDuration: number | null;
  sourceABC: string | null;
  sourceXYZ: string | null;
  delayed: boolean;
  players?: {
    abc: CourtPlayer[];
    xyz: CourtPlayer[];
    now: { abc: CourtPlayer; xyz: CourtPlayer } | null;
  };
};

export type CourtPlayer = { slot: string; firstName: string; lastName: string };

export function playerName(player: { firstName: string; lastName: string }) {
  return `${player.firstName} ${player.lastName}`;
}

export type Player = { id: string; firstName: string; lastName: string; eligible: boolean };

export type MatchDetail = MatchSummary & {
  losingSide: string | null;
  walkoverReason: string | null;
  lineup: Record<"A" | "B" | "C" | "X" | "Y" | "Z", { playerId: string; firstName: string; lastName: string } | null>;
  playersABC: Player[];
  playersXYZ: Player[];
  rubbers: Array<{
    id: string;
    order: number;
    slotABC: string;
    slotXYZ: string;
    condition: string;
    status: string;
    setsABC: number;
    setsXYZ: number;
    winnerSide: string | null;
    sets: Array<{ id: string; number: number; pointsABC: number | null; pointsXYZ: number | null; status: string }>;
  }>;
  flags: { score: boolean; correct: boolean; lineup: boolean; walkover: boolean; swap: boolean; start: boolean };
  setsToWin: number;
  rubbersToWin: number;
  maxSets: number;
  enterSetPoints: boolean;
  serviceHint: string;
};

export type Structure = {
  tournament: Tournament | null;
  categories: Array<{ id: string; name: string; sort_order: number; status: string; team_count: number | null }>;
  schools: Array<{ id: string; name: string; sortOrder: number }>;
  teams: Array<{ id: string; categoryId: string; schoolId: string; displayName: string }>;
  players: Array<{ id: string; teamId: string; firstName: string; lastName: string; eligible: boolean; sortOrder: number }>;
  tables: Array<{ id: string; name: string; active: boolean; sortOrder: number }>;
  groups: Array<{ id: string; categoryId: string; code: string; status: string; teams: Array<{ teamId: string; position: number }> }>;
  referees: Array<{ id: string; displayName: string; role: string }>;
};

export type StandingRow = {
  teamId: string;
  teamName: string;
  schoolName: string;
  placeFrom: number;
  placeTo: number;
  played: number;
  wins: number;
  losses: number;
  walkovers: number;
  classificationPoints: number;
  rubbersFor: number;
  rubbersAgainst: number;
  setsFor: number;
  setsAgainst: number;
  pointsFor: number;
  pointsAgainst: number;
  decided: boolean;
  detail: string;
  advances: boolean;
};

export type Bundle = {
  groups: Array<{ id: string; code: string; status: string; standings: { provisional: boolean; needsReferee: boolean; log: string[]; rows: StandingRow[] } }>;
  bracket: MatchSummary[];
  ranking: { complete: boolean; slots: Array<{ placeFrom: number; placeTo: number; teamId: string | null; teamName: string | null; pending: boolean; source: string }> };
};

export const statusLabel: Record<string, string> = {
  DRAFT: "szkic",
  REGISTRATION: "zgłoszenia",
  DRAW_CONFIRMED: "po losowaniu",
  IN_PROGRESS: "w trakcie",
  COMPLETED: "zakończony",
  SCHEDULED: "zaplanowany",
  READY: "gotowy",
  PENDING_PARTICIPANTS: "czeka na drużyny",
  WALKOVER: "walkower",
  CANCELLED: "odwołany",
  PENDING: "oczekuje",
  NOT_REQUIRED: "nie jest rozgrywany",
  BYE: "wolny los",
  ACTIVE: "aktywna",
  FINALIZED: "zatwierdzona",
};

export function labelStatus(status: string) {
  return statusLabel[status] ?? status;
}

export function teamLabel(team: { name: string | null } | null, source: string | null) {
  return team?.name || source || "—";
}

export function formatWhen(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("pl-PL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

export function placeLabel(from: number, to: number) {
  return from === to ? String(from) : `${from}–${to}`;
}

export function roleLabel(role: string) {
  return (
    {
      ADMIN: "Administrator",
      HEAD_REFEREE: "Sędzia główny",
      REFEREE: "Sędzia",
      VIEWER: "Widz",
    } as Record<string, string>
  )[role] ?? role;
}

export function conditionLabel(condition: string) {
  if (condition === "always") return "zawsze";
  if (condition === "if_tied") return "tylko przy remisie";
  if (condition === "if_neither_reached") return "dopóki żadna drużyna nie wygrała";
  return condition;
}

export async function downloadCsv(path: string, filename: string) {
  const current = token();
  const response = await fetch(path, { headers: current ? { Authorization: `Bearer ${current}` } : {} });
  if (!response.ok) throw new ApiError(response.status, "ERROR", "Nie udało się pobrać pliku", null);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
