import { dealTeams } from "../domain/draw.js";
import { roundRobin } from "../domain/roundRobin.js";
import {
  defaultRules,
  defaultSequence,
  groupCodes,
  normalizeRules,
  type GroupCount,
  type RulesConfig,
  type RubberTemplate,
  type SetsFormat,
  type TeamMatchLength,
} from "../domain/rules.js";
import { assertRole, type Actor } from "./auth.js";
import { all, get, nowIso, run, withTx, type DB } from "./db.js";
import { AppError } from "./errors.js";
import {
  categoryMatches,
  hasScore,
  id,
  insertSkeleton,
  isFinished,
  mustTournament,
  nextMatchNumber,
  pairKey,
  publicTournament,
  rulesOf,
  writeAudit,
  type MatchRow,
  type TournamentRow,
} from "./model.js";

const PRESET_SCHOOLS = [
  "SP 1 Kraków",
  "SP 3 Warszawa",
  "SP 5 Gdańsk",
  "SP 8 Poznań",
  "SP 12 Wrocław",
  "SP 15 Łódź",
  "SP 18 Lublin",
  "SP 21 Katowice",
  "SP 24 Szczecin",
  "SP 30 Bydgoszcz",
  "SP 33 Rzeszów",
  "SP 36 Białystok",
];

const FIRST_NAMES = ["Anna", "Bartek", "Celina", "Dawid", "Ewa", "Filip", "Gosia", "Hubert", "Iga", "Jan", "Kasia", "Leon", "Maja", "Nikodem", "Ola", "Piotr"];

export type SetupInput = {
  name: string;
  date: string;
  categoryNames: string[];
  groupCount: GroupCount;
  setsFormat: SetsFormat;
  teamMatchLength: TeamMatchLength;
  playersPerTeam: number;
  classificationMatches: boolean;
  slotMinutes: number;
  publishPlayerNames: boolean;
  enterSetPoints?: boolean;
  dayStart: string;
  stageBreakMinutes: number;
  tableCount: number;
  categoryTeamCounts?: number[];
  rubberSequence?: RubberTemplate[];
};

export type SchoolInput = {
  name: string;
  players?: Array<{ firstName: string; lastName: string }>;
  rosters?: Array<Array<{ firstName: string; lastName: string }>>;
};

async function assertFormatUnlocked(db: DB): Promise<void> {
  if (await get(db, "SELECT id FROM event_groups LIMIT 1")) {
    throw new AppError(422, "LOCKED", "Format można zmienić po cofnięciu losowania, zanim pojawią się wyniki");
  }
}

export async function saveSetup(db: DB, actor: Actor | null, input: SetupInput) {
  assertRole(actor, ["ADMIN"]);
  if (!input.name?.trim()) throw new AppError(422, "VALIDATION", "Podaj nazwę turnieju");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")) throw new AppError(422, "VALIDATION", "Data musi mieć format RRRR-MM-DD");
  const categoryNames = (input.categoryNames ?? []).map((name) => name.trim()).filter(Boolean);
  if (categoryNames.length < 1 || categoryNames.length > 4) {
    throw new AppError(422, "VALIDATION", "Turniej może mieć od 1 do 4 kategorii");
  }
  const teamCounts = categoryNames.map((_, index) => {
    const raw = input.categoryTeamCounts?.[index];
    const value = raw == null ? 10 : raw;
    if (!Number.isInteger(value) || value < 1 || value > 32) {
      throw new AppError(422, "VALIDATION", "Liczba drużyn w kategorii musi wynosić od 1 do 32");
    }
    if (value < input.groupCount) {
      throw new AppError(422, "VALIDATION", "Liczba drużyn w kategorii nie może być mniejsza niż liczba grup");
    }
    return value;
  });
  if (!Number.isInteger(input.tableCount) || input.tableCount < 1 || input.tableCount > 24) {
    throw new AppError(422, "VALIDATION", "Liczba stołów musi wynosić od 1 do 24");
  }
  const rules = normalizeRules({
    ...defaultRules(),
    groupCount: input.groupCount,
    setsFormat: input.setsFormat,
    teamMatchLength: input.teamMatchLength,
    playersPerTeam: input.playersPerTeam,
    classificationMatches: Boolean(input.classificationMatches),
    slotMinutes: input.slotMinutes,
    publishPlayerNames: Boolean(input.publishPlayerNames),
    enterSetPoints: input.enterSetPoints !== false,
    dayStart: input.dayStart,
    stageBreakMinutes: input.stageBreakMinutes,
    rubberSequence:
      input.rubberSequence && input.rubberSequence.length === input.teamMatchLength
        ? input.rubberSequence
        : defaultSequence(input.teamMatchLength),
  });
  return await withTx(db, async () => {
    await assertFormatUnlocked(db);
    const stamp = nowIso();
    let tournament = await get<TournamentRow>(db, "SELECT * FROM tournaments LIMIT 1");
    if (!tournament) {
      const tournamentId = id();
      await run(
        db,
        `INSERT INTO tournaments (id, name, event_date, timezone, status, rules_version, rules_config, created_at, updated_at)
         VALUES (?, ?, ?, 'Europe/Warsaw', 'DRAFT', 1, ?, ?, ?)`,
        tournamentId,
        input.name.trim(),
        input.date,
        JSON.stringify(rules),
        stamp,
        stamp,
      );
      tournament = await mustTournament(db);
    } else if (tournament.status !== "DRAFT" && tournament.status !== "REGISTRATION") {
      throw new AppError(422, "LOCKED", "Konfigurację zamraża zatwierdzone losowanie");
    } else {
      await run(
        db,
        `UPDATE tournaments SET name = ?, event_date = ?, rules_version = rules_version + 1, rules_config = ?, updated_at = ? WHERE id = ?`,
        input.name.trim(),
        input.date,
        JSON.stringify(rules),
        stamp,
        tournament.id,
      );
    }
    const teamCount = await get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM teams");
    const existing = await all<{ id: string; sort_order: number }>(db, "SELECT id, sort_order FROM categories WHERE tournament_id = ? ORDER BY sort_order", tournament.id);
    if ((teamCount?.count ?? 0) > 0 && existing.length !== categoryNames.length) {
      throw new AppError(422, "LOCKED", "Liczbę kategorii można zmienić przed utworzeniem drużyn");
    }
    if ((teamCount?.count ?? 0) === 0) {
      await run(db, "DELETE FROM categories WHERE tournament_id = ?", tournament.id);
      for (let index = 0; index < categoryNames.length; index += 1) {
        const name = categoryNames[index];
        await run(
          db,
          "INSERT INTO categories (id, tournament_id, name, sort_order, status, team_count) VALUES (?, ?, ?, ?, 'DRAFT', ?)",
          id(),
          tournament.id,
          name,
          index,
          teamCounts[index],
        );
      }
    } else {
      for (let index = 0; index < categoryNames.length; index += 1) {
        await run(db, "UPDATE categories SET name = ?, team_count = ? WHERE tournament_id = ? AND sort_order = ?", categoryNames[index], teamCounts[index], tournament.id, index);
      }
    }
    await syncTables(db, tournament.id, input.tableCount);
    await writeAudit(db, actor, { entityType: "tournament", entityId: tournament.id, action: "SAVE_SETUP", after: rules });
    return publicTournament(await mustTournament(db));
  });
}

async function syncTables(db: DB, tournamentId: string, tableCount: number): Promise<void> {
  const tables = await all<{ id: string }>(db, "SELECT id FROM court_tables WHERE tournament_id = ? ORDER BY sort_order", tournamentId);
  for (let index = 0; index < tableCount; index += 1) {
    const name = `Stół ${index + 1}`;
    if (tables[index]) {
      await run(db, "UPDATE court_tables SET name = ?, active = 1, sort_order = ? WHERE id = ?", name, index, tables[index].id);
    } else {
      await run(
        db,
        "INSERT INTO court_tables (id, tournament_id, name, active, sort_order) VALUES (?, ?, ?, 1, ?)",
        id(),
        tournamentId,
        name,
        index,
      );
    }
  }
  for (const extra of tables.slice(tableCount)) {
    const used = await get(db, "SELECT id FROM matches WHERE table_id = ? LIMIT 1", extra.id);
    if (used) await run(db, "UPDATE court_tables SET active = 0 WHERE id = ?", extra.id);
    else await run(db, "DELETE FROM court_tables WHERE id = ?", extra.id);
  }
}

export async function resetTournament(db: DB, actor: Actor | null): Promise<void> {
  assertRole(actor, ["ADMIN"]);
  await withTx(db, async () => {
    for (const table of ["sets", "rubbers", "lineups", "matches", "ranking_resolutions", "group_memberships", "event_groups", "players", "teams", "schools", "court_tables", "categories", "audit_log", "tournaments"]) {
      await run(db, `DELETE FROM ${table}`);
    }
    await writeAudit(db, actor, { entityType: "tournament", entityId: "reset", action: "RESET" });
  });
}

export async function generateRoster(
  db: DB,
  actor: Actor | null,
  input: { schools?: SchoolInput[]; count?: number; replace?: boolean; categoryCounts?: number[]; schoolNames?: string[] },
) {
  assertRole(actor, ["ADMIN"]);
  return await withTx(db, async () => {
    await assertFormatUnlocked(db);
    const tournament = await mustTournament(db);
    const rules = rulesOf(tournament);
    const categories = await all<{ id: string; sort_order: number; team_count: number | null }>(db, "SELECT id, sort_order, team_count FROM categories WHERE tournament_id = ? ORDER BY sort_order", tournament.id);
    if (categories.length === 0) throw new AppError(422, "STATE", "Najpierw zapisz kategorie");
    if (input.replace !== false && await get(db, "SELECT id FROM schools LIMIT 1")) {
      await run(db, "DELETE FROM players");
      await run(db, "DELETE FROM teams");
      await run(db, "DELETE FROM schools");
    }
    const explicit = input.schools ?? (input.count == null ? null : Array.from({ length: input.count }, (_, index) => ({ name: PRESET_SCHOOLS[index] ?? `Szkoła ${index + 1}` })));
    const counts = explicit
      ? categories.map(() => explicit.length)
      : categories.map((category, index) => {
          const value = input.categoryCounts?.[index] ?? category.team_count ?? 10;
          if (!Number.isInteger(value) || value < rules.groupCount || value > 32) {
            throw new AppError(422, "VALIDATION", "Liczba drużyn w kategorii nie może być mniejsza niż liczba grup ani większa niż 32");
          }
          return value;
        });
    const named = (input.schoolNames ?? []).map((name) => name.trim()).filter(Boolean);
    const schools: SchoolInput[] = explicit ?? Array.from({ length: Math.max(...counts) }, (_, index) => ({
      name: named[index] || PRESET_SCHOOLS[index] || `Szkoła ${index + 1}`,
    }));
    if (schools.some((school) => !school.name.trim())) throw new AppError(422, "VALIDATION", "Szkoła musi mieć nazwę");
    if (counts.some((count) => count < rules.groupCount)) {
      throw new AppError(422, "VALIDATION", "Liczba drużyn nie może być mniejsza niż liczba grup");
    }
    const schoolIds: string[] = [];
    for (let schoolIndex = 0; schoolIndex < schools.length; schoolIndex += 1) {
      const name = schools[schoolIndex].name.trim();
      const schoolId = id();
      schoolIds.push(schoolId);
      await run(db, "INSERT INTO schools (id, tournament_id, name, sort_order) VALUES (?, ?, ?, ?)", schoolId, tournament.id, name, schoolIndex);
    }
    for (let categoryIndex = 0; categoryIndex < categories.length; categoryIndex += 1) {
      const category = categories[categoryIndex];
      const count = counts[categoryIndex] ?? 0;
      await run(db, "UPDATE categories SET team_count = ? WHERE id = ?", count, category.id);
      for (let schoolIndex = 0; schoolIndex < count; schoolIndex += 1) {
        const school = schools[schoolIndex];
        const teamId = id();
        await run(
          db,
          "INSERT INTO teams (id, category_id, school_id, display_name, status) VALUES (?, ?, ?, ?, 'ACTIVE')",
          teamId,
          category.id,
          schoolIds[schoolIndex],
          school.name.trim(),
        );
        const roster = school.rosters?.[categoryIndex] ?? school.players ?? placeholderRoster(rules.playersPerTeam, schoolIndex, categoryIndex);
        for (let playerIndex = 0; playerIndex < roster.length; playerIndex += 1) {
          const player = roster[playerIndex];
          await run(
            db,
            "INSERT INTO players (id, team_id, first_name, last_name, eligible, sort_order) VALUES (?, ?, ?, ?, 1, ?)",
            id(),
            teamId,
            player.firstName.trim() || "Zawodnik",
            player.lastName.trim() || `${playerIndex + 1}`,
            playerIndex,
          );
        }
      }
    }
    if (tournament.status === "DRAFT") {
      await run(db, "UPDATE tournaments SET status = 'REGISTRATION', updated_at = ? WHERE id = ?", nowIso(), tournament.id);
    }
    await writeAudit(db, actor, { entityType: "tournament", entityId: tournament.id, action: "GENERATE_ROSTER", after: { schools: schools.length } });
    return { schools: schools.length, categories: categories.length };
  });
}

function placeholderRoster(count: number, schoolIndex: number, categoryIndex: number) {
  return Array.from({ length: count }, (_, index) => ({
    firstName: FIRST_NAMES[(schoolIndex + index + categoryIndex) % FIRST_NAMES.length],
    lastName: `Zawodnik ${schoolIndex * 10 + categoryIndex * 3 + index + 1}`,
  }));
}

export async function updateSchool(db: DB, actor: Actor | null, schoolId: string, name: string): Promise<void> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  if (!name.trim()) throw new AppError(422, "VALIDATION", "Podaj nazwę szkoły");
  await withTx(db, async () => {
    await run(db, "UPDATE schools SET name = ? WHERE id = ?", name.trim(), schoolId);
    await run(db, "UPDATE teams SET display_name = ? WHERE school_id = ?", name.trim(), schoolId);
    await writeAudit(db, actor, { entityType: "school", entityId: schoolId, action: "RENAME", after: { name } });
  });
}

export async function deleteSchool(db: DB, actor: Actor | null, schoolId: string): Promise<void> {
  assertRole(actor, ["ADMIN"]);
  await withTx(db, async () => {
    await assertFormatUnlocked(db);
    await run(db, "DELETE FROM schools WHERE id = ?", schoolId);
    await writeAudit(db, actor, { entityType: "school", entityId: schoolId, action: "DELETE" });
  });
}

export async function addPlayer(db: DB, actor: Actor | null, teamId: string, firstName: string, lastName: string): Promise<void> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  if (!await get(db, "SELECT id FROM teams WHERE id = ?", teamId)) throw new AppError(404, "NOT_FOUND", "Nie znaleziono drużyny");
  const order = await get<{ max_order: number | null }>(db, "SELECT MAX(sort_order) AS max_order FROM players WHERE team_id = ?", teamId);
  await run(
    db,
    "INSERT INTO players (id, team_id, first_name, last_name, eligible, sort_order) VALUES (?, ?, ?, ?, 1, ?)",
    id(),
    teamId,
    firstName.trim() || "Zawodnik",
    lastName.trim() || "Nowy",
    (order?.max_order ?? -1) + 1,
  );
}

export async function updatePlayer(
  db: DB,
  actor: Actor | null,
  playerId: string,
  input: { firstName: string; lastName: string; eligible: boolean },
): Promise<void> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  if (!input.lastName?.trim()) throw new AppError(422, "VALIDATION", "Nazwisko jest wymagane");
  const used = await get(
    db,
    `SELECT l.player_id FROM lineups l JOIN sets s ON 1=1
     WHERE l.player_id = ? AND EXISTS (
       SELECT 1 FROM rubbers r JOIN sets st ON st.rubber_id = r.id
       WHERE r.match_id = l.match_id AND st.points_abc IS NOT NULL
     ) LIMIT 1`,
    playerId,
  );
  if (used && input.eligible === false) {
    throw new AppError(422, "LOCKED", "Nie wycofuj zawodnika, który ma już wynik w protokole");
  }
  await run(
    db,
    "UPDATE players SET first_name = ?, last_name = ?, eligible = ? WHERE id = ?",
    input.firstName.trim() || "Zawodnik",
    input.lastName.trim(),
    input.eligible ? 1 : 0,
    playerId,
  );
  await writeAudit(db, actor, { entityType: "player", entityId: playerId, action: "UPDATE_PLAYER", after: input });
}

export async function deletePlayer(db: DB, actor: Actor | null, playerId: string): Promise<void> {
  assertRole(actor, ["ADMIN"]);
  if (await get(db, "SELECT player_id FROM lineups WHERE player_id = ? LIMIT 1", playerId)) {
    throw new AppError(422, "LOCKED", "Zawodnik jest wpisany do składu meczu");
  }
  await run(db, "DELETE FROM players WHERE id = ?", playerId);
}

export async function previewDraw(db: DB, actor: Actor | null, categoryId: string, seed?: number) {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  const rules = rulesOf(await mustTournament(db));
  const teams = await all<{ id: string }>(
    db,
    `SELECT t.id FROM teams t JOIN schools s ON s.id = t.school_id WHERE t.category_id = ? ORDER BY s.sort_order`,
    categoryId,
  );
  if (teams.length < rules.groupCount) throw new AppError(422, "VALIDATION", "Za mało drużyn do tego podziału na grupy");
  return dealTeams(teams.map((team) => team.id), rules.groupCount, seed);
}

export async function confirmDraw(
  db: DB,
  actor: Actor | null,
  categoryId: string,
  assignments: Array<{ teamId: string; groupCode: string; position: number }>,
) {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  return await withTx(db, async () => {
    const tournament = await mustTournament(db);
    const rules = rulesOf(tournament);
    if (await get(db, "SELECT id FROM event_groups WHERE category_id = ? LIMIT 1", categoryId)) {
      throw new AppError(422, "STATE", "Losowanie tej kategorii jest już zatwierdzone");
    }
    const teams = await all<{ id: string }>(db, "SELECT id FROM teams WHERE category_id = ?", categoryId);
    const codes = groupCodes(rules.groupCount);
    const grouped = new Map(codes.map((code) => [code, [] as Array<{ teamId: string; position: number }>]));
    const seen = new Set<string>();
    for (const assignment of assignments) {
      const bucket = grouped.get(assignment.groupCode);
      if (!bucket) throw new AppError(422, "VALIDATION", "Nieprawidłowy kod grupy");
      if (seen.has(assignment.teamId)) throw new AppError(422, "VALIDATION", "Drużyna może trafić tylko do jednej grupy");
      seen.add(assignment.teamId);
      bucket.push({ teamId: assignment.teamId, position: assignment.position });
    }
    if (seen.size !== teams.length || teams.some((team) => !seen.has(team.id))) {
      throw new AppError(422, "VALIDATION", "Każda drużyna kategorii musi być dokładnie w jednej grupie");
    }
    for (const [code, rows] of grouped) {
      if (rows.length === 0) throw new AppError(422, "VALIDATION", `Grupa ${code} nie może być pusta`);
      const positions = rows.map((row) => row.position).sort((left, right) => left - right);
      if (positions.some((position, index) => position !== index + 1)) {
        throw new AppError(422, "VALIDATION", `Pozycje w grupie ${code} muszą iść od 1`);
      }
    }
    for (const code of codes) {
      const groupId = `grp:${categoryId}:${code}`;
      await run(db, "INSERT INTO event_groups (id, category_id, code, status) VALUES (?, ?, ?, 'ACTIVE')", groupId, categoryId, code);
      for (const row of grouped.get(code) ?? []) {
        await run(db, "INSERT INTO group_memberships (group_id, team_id, draw_position) VALUES (?, ?, ?)", groupId, row.teamId, row.position);
      }
    }
    await run(db, "UPDATE categories SET status = 'ACTIVE' WHERE id = ?", categoryId);
    await generateGroupMatchesUnlocked(db, categoryId);
    const categories = await all<{ id: string }>(db, "SELECT id FROM categories WHERE tournament_id = ?", tournament.id);
    let drawn = categories.length > 0;
    for (const category of categories) {
      if (!await get(db, "SELECT id FROM event_groups WHERE category_id = ? LIMIT 1", category.id)) drawn = false;
    }
    await run(
      db,
      "UPDATE tournaments SET status = ?, updated_at = ? WHERE id = ?",
      drawn ? "DRAW_CONFIRMED" : "REGISTRATION",
      nowIso(),
      tournament.id,
    );
    await writeAudit(db, actor, { entityType: "category", entityId: categoryId, action: "CONFIRM_DRAW", after: assignments });
    return { matches: (await categoryMatches(db, categoryId)).length };
  });
}

export async function generateGroupMatches(db: DB, actor: Actor | null, categoryId: string): Promise<{ created: number; }> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  return await withTx(db, async () => ({ created: await generateGroupMatchesUnlocked(db, categoryId) }));
}

async function generateGroupMatchesUnlocked(db: DB, categoryId: string): Promise<number> {
  const tournament = await mustTournament(db);
  const rules = rulesOf(tournament);
  const groups = await all<{ id: string }>(db, "SELECT id FROM event_groups WHERE category_id = ? ORDER BY code", categoryId);
  if (groups.length === 0) throw new AppError(422, "STATE", "Najpierw zatwierdź losowanie");
  let created = 0;
  for (const group of groups) {
    const members = await all<{ team_id: string }>(
      db,
      "SELECT team_id FROM group_memberships WHERE group_id = ? ORDER BY draw_position",
      group.id,
    );
    for (const round of roundRobin(members.length)) {
      for (const [home, away] of round.matches) {
        const left = members[home - 1]?.team_id;
        const right = members[away - 1]?.team_id;
        if (!left || !right) continue;
        const matchId = `g:${group.id}:${home}-${away}`;
        if (await get(db, "SELECT id FROM matches WHERE id = ?", matchId)) continue;
        await insertSkeleton(db, rules, {
          id: matchId,
          tournamentId: tournament.id,
          categoryId,
          groupId: group.id,
          number: await nextMatchNumber(db, tournament.id),
          stage: "GROUP",
          round: round.round,
          teamAbcId: left,
          teamXyzId: right,
          pair: pairKey(left, right),
          label: `Kolejka ${round.round}`,
          status: "SCHEDULED",
        });
        created += 1;
      }
    }
  }
  await writeAudit(db, null, { entityType: "category", entityId: categoryId, action: "GENERATE_GROUP_MATCHES", after: { created } });
  return created;
}

export async function rollbackDraw(db: DB, actor: Actor | null, categoryId: string): Promise<void> {
  assertRole(actor, ["ADMIN"]);
  await withTx(db, async () => {
    const played = await all<MatchRow>(db, "SELECT * FROM matches WHERE category_id = ?", categoryId);
    for (const match of played) {
      if (isFinished(match) || match.status === "IN_PROGRESS" || await hasScore(db, match.id)) {
        throw new AppError(422, "LOCKED", "Nie można cofnąć losowania, bo w kategorii są już wyniki");
      }
    }
    await run(db, "DELETE FROM matches WHERE category_id = ?", categoryId);
    await run(db, "DELETE FROM event_groups WHERE category_id = ?", categoryId);
    await run(db, "UPDATE categories SET status = 'DRAFT' WHERE id = ?", categoryId);
    const tournament = await mustTournament(db);
    const remaining = await get(db, "SELECT id FROM event_groups LIMIT 1");
    await run(
      db,
      "UPDATE tournaments SET status = ?, updated_at = ? WHERE id = ?",
      remaining ? tournament.status : "REGISTRATION",
      nowIso(),
      tournament.id,
    );
    await writeAudit(db, actor, { entityType: "category", entityId: categoryId, action: "ROLLBACK_DRAW" });
  });
}

export async function rulesSnapshot(db: DB): Promise<RulesConfig> {
  const tournament = await get<TournamentRow>(db, "SELECT * FROM tournaments LIMIT 1");
  return tournament ? rulesOf(tournament) : defaultRules();
}
