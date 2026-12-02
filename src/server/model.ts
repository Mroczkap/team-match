import { randomUUID } from "node:crypto";
import { defaultRules, defaultSequence, maxSets, normalizeRules, type RulesConfig } from "../domain/rules.js";
import type { FinishedMatch } from "../domain/standings.js";
import { all, get, nowIso, run, type DB } from "./db.js";
import { AppError } from "./errors.js";
import type { Actor } from "./auth.js";

export type TournamentRow = {
  id: string;
  name: string;
  event_date: string;
  timezone: string;
  status: string;
  rules_version: number;
  rules_config: string;
  created_at: string;
  updated_at: string;
};

export type CategoryRow = {
  id: string;
  tournament_id: string;
  name: string;
  sort_order: number;
  status: string;
};

export type MatchRow = {
  id: string;
  tournament_id: string;
  category_id: string;
  group_id: string | null;
  match_number: number;
  stage: string;
  round_number: number | null;
  bracket_key: string | null;
  label: string | null;
  team_abc_id: string | null;
  team_xyz_id: string | null;
  source_abc: string | null;
  source_xyz: string | null;
  depends_on: string | null;
  pair_key: string | null;
  table_id: string | null;
  referee_id: string | null;
  scheduled_at: string | null;
  planned_duration: number | null;
  started_at: string | null;
  finished_at: string | null;
  status: string;
  score_abc: number | null;
  score_xyz: number | null;
  winner_team_id: string | null;
  decision_type: string | null;
  walkover_reason: string | null;
  losing_side: string | null;
  version: number;
};

export type RubberRow = {
  id: string;
  match_id: string;
  sort_order: number;
  slot_abc: "A" | "B" | "C";
  slot_xyz: "X" | "Y" | "Z";
  play_condition: "always" | "if_neither_reached" | "if_tied";
  status: string;
  sets_abc: number;
  sets_xyz: number;
  winner_side: string | null;
};

export type SetRow = {
  id: string;
  rubber_id: string;
  set_number: number;
  points_abc: number | null;
  points_xyz: number | null;
  status: string;
};

export type PlayerRow = {
  id: string;
  team_id: string;
  first_name: string;
  last_name: string;
  eligible: number;
  external_id: string | null;
  sort_order: number;
};

export function id(): string {
  return randomUUID();
}

export async function mustTournament(db: DB): Promise<TournamentRow> {
  const row = await get<TournamentRow>(db, "SELECT * FROM tournaments LIMIT 1");
  if (!row) throw new AppError(422, "MISSING", "Najpierw zapisz konfigurację turnieju");
  return row;
}

export function rulesOf(row: TournamentRow): RulesConfig {
  return normalizeRules(JSON.parse(row.rules_config) as RulesConfig);
}

export function publicTournament(row: TournamentRow) {
  const rules = rulesOf(row);
  return {
    id: row.id,
    name: row.name,
    date: row.event_date,
    timezone: row.timezone,
    status: row.status,
    rulesVersion: row.rules_version,
    rules,
  };
}

export async function writeAudit(
  db: DB,
  actor: Actor | null,
  entry: { entityType: string; entityId: string; action: string; before?: unknown; after?: unknown; reason?: string | null },
): Promise<void> {
  await run(
    db,
    `INSERT INTO audit_log (id, actor_id, entity_type, entity_id, action, before_json, after_json, reason, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id(),
    actor?.id ?? null,
    entry.entityType,
    entry.entityId,
    entry.action,
    entry.before === undefined ? null : JSON.stringify(entry.before),
    entry.after === undefined ? null : JSON.stringify(entry.after),
    entry.reason ?? null,
    nowIso(),
  );
}

export function pairKey(left: string, right: string): string {
  return [left, right].sort().join("|");
}

export function isFinished(match: Pick<MatchRow, "status" | "decision_type">): boolean {
  return match.status === "COMPLETED" || match.status === "WALKOVER" || match.decision_type === "BYE";
}

export function loserOf(match: Pick<MatchRow, "winner_team_id" | "team_abc_id" | "team_xyz_id">): string | null {
  if (!match.winner_team_id) return null;
  if (match.winner_team_id === match.team_abc_id) return match.team_xyz_id;
  if (match.winner_team_id === match.team_xyz_id) return match.team_abc_id;
  return null;
}

export function assertVersion(match: MatchRow, expectedVersion: number): void {
  if (match.version !== expectedVersion) {
    throw new AppError(409, "VERSION", "Ten mecz został właśnie zmieniony. Odśwież protokół i zapisz ponownie.", {
      matchId: match.id,
      version: match.version,
    });
  }
}

export async function matchById(db: DB, matchId: string): Promise<MatchRow> {
  const match = await get<MatchRow>(db, "SELECT * FROM matches WHERE id = ?", matchId);
  if (!match) throw new AppError(404, "NOT_FOUND", "Nie znaleziono meczu");
  return match;
}

export async function rubbersOf(db: DB, matchId: string): Promise<RubberRow[]> {
  return await all<RubberRow>(db, "SELECT * FROM rubbers WHERE match_id = ? ORDER BY sort_order", matchId);
}

export async function setsOf(db: DB, matchId: string): Promise<SetRow[]> {
  return await all<SetRow>(
    db,
    `SELECT s.* FROM sets s JOIN rubbers r ON r.id = s.rubber_id WHERE r.match_id = ? ORDER BY r.sort_order, s.set_number`,
    matchId,
  );
}

export async function hasScore(db: DB, matchId: string): Promise<boolean> {
  return Boolean(
    await get(db, `SELECT s.id FROM sets s JOIN rubbers r ON r.id = s.rubber_id WHERE r.match_id = ? AND s.points_abc IS NOT NULL LIMIT 1`, matchId),
  );
}

export async function isLockedMatch(db: DB, match: MatchRow): Promise<boolean> {
  if (match.decision_type === "BYE") return false;
  if (match.status === "IN_PROGRESS" || match.status === "WALKOVER") return true;
  if (match.status === "COMPLETED") return true;
  if (match.started_at) return true;
  return await hasScore(db, match.id);
}

export async function nextMatchNumber(db: DB, tournamentId: string): Promise<number> {
  const row = await get<{ max_number: number | null }>(
    db,
    "SELECT MAX(match_number) AS max_number FROM matches WHERE tournament_id = ?",
    tournamentId,
  );
  return (row?.max_number ?? 0) + 1;
}

export async function insertSkeleton(
  db: DB,
  rules: RulesConfig,
  match: {
    id: string;
    tournamentId: string;
    categoryId: string;
    groupId?: string | null;
    number: number;
    stage: string;
    round: number | null;
    bracketKey?: string | null;
    label?: string | null;
    teamAbcId?: string | null;
    teamXyzId?: string | null;
    sourceAbc?: string | null;
    sourceXyz?: string | null;
    dependsOn?: string[];
    pair?: string | null;
    status: string;
  },
): Promise<void> {
  await run(
    db,
    `INSERT INTO matches (
      id, tournament_id, category_id, group_id, match_number, stage, round_number, bracket_key, label,
      team_abc_id, team_xyz_id, source_abc, source_xyz, depends_on, pair_key, status, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    match.id,
    match.tournamentId,
    match.categoryId,
    match.groupId ?? null,
    match.number,
    match.stage,
    match.round,
    match.bracketKey ?? null,
    match.label ?? null,
    match.teamAbcId ?? null,
    match.teamXyzId ?? null,
    match.sourceAbc ?? null,
    match.sourceXyz ?? null,
    match.dependsOn ? JSON.stringify(match.dependsOn) : null,
    match.pair ?? null,
    match.status,
  );
  const limit = maxSets(rules.setsFormat);
  for (const template of rules.rubberSequence) {
    const rubberId = `${match.id}:r${template.order}`;
    await run(
      db,
      `INSERT INTO rubbers (id, match_id, sort_order, slot_abc, slot_xyz, play_condition, status, sets_abc, sets_xyz)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, 0)`,
      rubberId,
      match.id,
      template.order,
      template.slotABC,
      template.slotXYZ,
      template.condition,
    );
    for (let number = 1; number <= limit; number += 1) {
      await run(
        db,
        `INSERT INTO sets (id, rubber_id, set_number, points_abc, points_xyz, status) VALUES (?, ?, ?, NULL, NULL, 'PENDING')`,
        `${rubberId}:s${number}`,
        rubberId,
        number,
      );
    }
  }
}

export async function clearMatchPlay(db: DB, matchId: string): Promise<void> {
  await run(db, "DELETE FROM lineups WHERE match_id = ?", matchId);
  const rubbers = await rubbersOf(db, matchId);
  for (const rubber of rubbers) {
    await run(db, "UPDATE rubbers SET status = 'PENDING', sets_abc = 0, sets_xyz = 0, winner_side = NULL WHERE id = ?", rubber.id);
    await run(db, "UPDATE sets SET points_abc = NULL, points_xyz = NULL, status = 'PENDING' WHERE rubber_id = ?", rubber.id);
  }
}

export async function categoryMatches(db: DB, categoryId: string): Promise<MatchRow[]> {
  return await all<MatchRow>(db, "SELECT * FROM matches WHERE category_id = ? ORDER BY match_number", categoryId);
}

export async function groupTeamIds(db: DB, groupId: string): Promise<string[]> {
  return (await all<{ team_id: string }>(
    db,
    "SELECT team_id FROM group_memberships WHERE group_id = ? ORDER BY draw_position",
    groupId,
  )).map((row) => row.team_id);
}

export async function finishedGroupMatches(db: DB, groupId: string): Promise<FinishedMatch[]> {
  const matches = await all<MatchRow>(
    db,
    "SELECT * FROM matches WHERE group_id = ? AND stage = 'GROUP' AND status IN ('COMPLETED', 'WALKOVER')",
    groupId,
  );
  const finished: FinishedMatch[] = [];
  for (const match of matches) {
    if (!match.team_abc_id || !match.team_xyz_id || match.score_abc == null || match.score_xyz == null) continue;
    const sets = (await setsOf(db, match.id)).filter((set) => set.status === "COMPLETED" && set.points_abc != null && set.points_xyz != null);
    const markers = sets.length > 0 && sets.every((set) => (set.points_abc === 1 && set.points_xyz === 0) || (set.points_abc === 0 && set.points_xyz === 1));
    let setsABC = 0;
    let setsXYZ = 0;
    let pointsABC = 0;
    let pointsXYZ = 0;
    for (const set of sets) {
      if ((set.points_abc ?? 0) > (set.points_xyz ?? 0)) setsABC += 1;
      else setsXYZ += 1;
      if (!markers) {
        pointsABC += set.points_abc ?? 0;
        pointsXYZ += set.points_xyz ?? 0;
      }
    }
    finished.push({
      teamABCId: match.team_abc_id,
      teamXYZId: match.team_xyz_id,
      scoreABC: match.score_abc,
      scoreXYZ: match.score_xyz,
      setsABC,
      setsXYZ,
      pointsABC,
      pointsXYZ,
      walkover: match.decision_type === "WALKOVER",
    });
  }
  return finished;
}

export async function resolutionsOf(db: DB, groupId: string) {
  return (await all<{ affected_team_ids: string; ordered_team_ids: string; reason: string }>(
    db,
    "SELECT affected_team_ids, ordered_team_ids, reason FROM ranking_resolutions WHERE group_id = ? ORDER BY decided_at",
    groupId,
  )).map((row) => ({
    teamIds: JSON.parse(row.affected_team_ids) as string[],
    orderedTeamIds: JSON.parse(row.ordered_team_ids) as string[],
    reason: row.reason,
  }));
}

export async function teamNames(db: DB): Promise<Map<string, { name: string; school: string; }>> {
  const rows = await all<{ id: string; display_name: string; school_name: string }>(
    db,
    `SELECT t.id, t.display_name, s.name AS school_name FROM teams t JOIN schools s ON s.id = t.school_id`,
  );
  return new Map(rows.map((row) => [row.id, { name: row.display_name, school: row.school_name }]));
}

export function initialRulesJson(): string {
  return JSON.stringify(defaultRules());
}

export function sequenceOrDefault(length: RulesConfig["teamMatchLength"], sequence: RulesConfig["rubberSequence"] | undefined) {
  if (!sequence || sequence.length !== length) return defaultSequence(length);
  return sequence;
}
