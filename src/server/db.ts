import { AsyncLocalStorage } from "node:async_hooks";
import { MongoClient, type ClientSession, type Db } from "mongodb";

export type DB = Db;

type Row = Record<string, unknown>;
type Doc = { _id: string } & Row;

const sessions = new AsyncLocalStorage<ClientSession>();
const TABLES = [
  "users",
  "sessions",
  "tournaments",
  "categories",
  "schools",
  "teams",
  "players",
  "court_tables",
  "event_groups",
  "group_memberships",
  "matches",
  "lineups",
  "rubbers",
  "sets",
  "ranking_resolutions",
  "audit_log",
];

const holders = globalThis as { __mongoClients?: Map<string, Promise<MongoClient>> };

function clientCache(): Map<string, Promise<MongoClient>> {
  holders.__mongoClients ??= new Map();
  return holders.__mongoClients;
}

function databaseName(uri: string): string {
  const override = process.env.MONGODB_DB?.trim();
  if (override) return override;
  const withoutQuery = uri.split("?")[0] ?? uri;
  const scheme = withoutQuery.indexOf("://");
  const slash = withoutQuery.lastIndexOf("/");
  if (slash > scheme + 2) {
    const name = withoutQuery.slice(slash + 1);
    if (name) return name;
  }
  return "team-tournament";
}

async function clientFor(uri: string): Promise<MongoClient> {
  const cache = clientCache();
  let pending = cache.get(uri);
  if (!pending) {
    pending = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000 }).connect();
    cache.set(uri, pending);
  }
  return pending;
}

async function prepare(db: DB): Promise<void> {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name));
  for (const name of TABLES) {
    if (!existing.has(name)) await db.createCollection(name);
  }
  await db.collection("users").createIndex({ username: 1 }, { unique: true });
  await db.collection("sessions").createIndex({ token: 1 }, { unique: true });
  await db.collection("matches").createIndex(
    { category_id: 1, bracket_key: 1 },
    { unique: true, partialFilterExpression: { bracket_key: { $type: "string" } } },
  );
  await db.collection("matches").createIndex(
    { group_id: 1, pair_key: 1 },
    { unique: true, partialFilterExpression: { pair_key: { $type: "string" } } },
  );
  await db.collection("lineups").createIndex({ match_id: 1, slot: 1 }, { unique: true });
  await db.collection("lineups").createIndex({ match_id: 1, player_id: 1 }, { unique: true });
}

export async function openDatabase(file?: string): Promise<DB> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error(
      process.env.VERCEL
        ? "Na Vercelu ustaw MONGODB_URI na connection string z MongoDB Atlas."
        : "Ustaw MONGODB_URI. Wklej connection string z MongoDB Atlas albo lokalny adres mongodb://127.0.0.1:27017/team-tournament.",
    );
  }
  const client = await clientFor(uri);
  const name = file === ":memory:" ? `t${Math.random().toString(16).slice(2)}` : databaseName(uri);
  const db = client.db(name);
  await prepare(db);
  return db;
}

function opt(): { session?: ClientSession } {
  const current = sessions.getStore();
  return current ? { session: current } : {};
}

function tableOf(db: DB, name: string) {
  return db.collection<Doc>(name);
}

async function raw(db: DB, table: string): Promise<Doc[]> {
  return tableOf(db, table).find({}, opt()).toArray();
}

function strip(doc: Doc): Row {
  const row: Row = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key !== "_id") row[key] = value;
  }
  return row;
}

function documentId(table: string, fields: Row): string {
  if (typeof fields.id === "string") return fields.id;
  if (table === "sessions" && typeof fields.token === "string") return fields.token;
  if (table === "lineups") return `${fields.match_id}:${fields.slot}`;
  if (table === "group_memberships") return `${fields.group_id}:${fields.team_id}`;
  return `${table}:${Math.random().toString(16).slice(2)}`;
}

export async function withTx<T>(db: DB, fn: () => Promise<T>): Promise<T> {
  if (sessions.getStore()) return fn();
  const session = db.client.startSession();
  try {
    let value!: T;
    await session.withTransaction(async () => {
      value = await sessions.run(session, fn);
    });
    return value;
  } finally {
    await session.endSession();
  }
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "'") quote = !quote;
    else if (!quote && char === "(") depth += 1;
    else if (!quote && char === ")") depth -= 1;
    else if (!quote && depth === 0 && text.startsWith(separator, index)) {
      parts.push(text.slice(start, index).trim());
      index += separator.length - 1;
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

type Cursor = { i: number };

function evalExpr(expr: string, doc: Row, params: unknown[], cursor: Cursor): unknown {
  if (expr === "?") return params[cursor.i++];
  if (/^null$/i.test(expr)) return null;
  if (/^-?\d+$/.test(expr)) return Number(expr);
  const quoted = /^'((?:[^']|'')*)'$/.exec(expr);
  if (quoted) return quoted[1].replaceAll("''", "'");
  const plus = /^(\w+)\s*\+\s*1$/i.exec(expr);
  if (plus) return Number(doc[plus[1]] ?? 0) + 1;
  const coal = /^COALESCE\((\w+),\s*\?\)$/i.exec(expr);
  if (coal) {
    const value = params[cursor.i++];
    return doc[coal[1]] == null ? value : doc[coal[1]];
  }
  const branch = /^CASE WHEN \? THEN COALESCE\((\w+),\s*\?\) ELSE (\w+) END$/i.exec(expr);
  if (branch) {
    const flag = params[cursor.i++];
    const fallback = params[cursor.i++];
    return flag ? (doc[branch[1]] == null ? fallback : doc[branch[1]]) : doc[branch[2]];
  }
  throw new Error(`Nieobsługiwane wyrażenie SQL: ${expr}`);
}

function fieldOf(row: Row, expr: string): unknown {
  if (expr === "r.sort_order") return row.rubber_sort_order ?? row.sort_order;
  if (expr === "c.sort_order") return row.category_sort_order ?? row.sort_order;
  const name = expr.includes(".") ? expr.slice(expr.lastIndexOf(".") + 1) : expr;
  return row[name];
}

function rowMatches(row: Row, where: string, params: unknown[]): boolean {
  if (!where) return true;
  const cursor: Cursor = { i: 0 };
  for (const cond of splitTop(where, " AND ")) {
    if (!matchCond(row, cond, params, cursor)) return false;
  }
  return true;
}

function matchCond(row: Row, cond: string, params: unknown[], cursor: Cursor): boolean {
  let matched: RegExpExecArray | null;
  if ((matched = /^([\w.]+) IS NOT NULL$/i.exec(cond))) return fieldOf(row, matched[1]) != null;
  if ((matched = /^([\w.]+) IS NULL$/i.exec(cond))) return fieldOf(row, matched[1]) == null;
  if ((matched = /^([\w.]+) NOT IN \((.*)\)$/i.exec(cond))) return !parseList(matched[2], params, cursor).includes(fieldOf(row, matched[1]));
  if ((matched = /^([\w.]+) IN \((.*)\)$/i.exec(cond))) return parseList(matched[2], params, cursor).includes(fieldOf(row, matched[1]));
  if ((matched = /^([\w.]+) <> \?$/i.exec(cond))) return fieldOf(row, matched[1]) !== params[cursor.i++];
  if ((matched = /^([\w.]+) = \?$/i.exec(cond))) return fieldOf(row, matched[1]) === params[cursor.i++];
  if ((matched = /^([\w.]+) = (-?\d+)$/i.exec(cond))) return fieldOf(row, matched[1]) === Number(matched[2]);
  if ((matched = /^([\w.]+) = '((?:[^']|'')*)'$/i.exec(cond))) return fieldOf(row, matched[1]) === matched[2].replaceAll("''", "'");
  throw new Error(`Nieobsługiwany warunek SQL: ${cond}`);
}

function parseList(body: string, params: unknown[], cursor: Cursor): unknown[] {
  return splitTop(body, ",").map((token) => evalExpr(token.trim(), {}, params, cursor));
}

function compareRows(order: string) {
  const keys = order.split(",").map((part) => {
    const [expr, direction] = part.trim().split(/\s+/);
    return { expr, desc: direction?.toUpperCase() === "DESC" };
  });
  return (left: Row, right: Row) => {
    for (const key of keys) {
      const a = fieldOf(left, key.expr);
      const b = fieldOf(right, key.expr);
      if (a == null && b == null) continue;
      if (a == null) return key.desc ? 1 : -1;
      if (b == null) return key.desc ? -1 : 1;
      const delta = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "pl");
      if (delta !== 0) return key.desc ? -delta : delta;
    }
    return 0;
  };
}

type SelectParts = { columns: string; where: string; order: string; limit: number | null };

function parseSelect(sql: string): SelectParts {
  let body = sql;
  const limitMatch = body.match(/\sLIMIT\s+(\d+)$/i);
  const limit = limitMatch ? Number(limitMatch[1]) : null;
  if (limitMatch?.index !== undefined) body = body.slice(0, limitMatch.index);
  const orderMatch = body.match(/\sORDER BY\s+(.+)$/i);
  const order = orderMatch?.[1]?.trim() ?? "";
  if (orderMatch?.index !== undefined) body = body.slice(0, orderMatch.index);
  const whereMatch = body.match(/\sWHERE\s+(.+)$/i);
  const where = whereMatch?.[1]?.trim() ?? "";
  if (whereMatch?.index !== undefined) body = body.slice(0, whereMatch.index);
  const from = body.match(/^SELECT\s+(.+?)\s+FROM\s+/i);
  if (!from) throw new Error(`Nieobsługiwane zapytanie SQL: ${sql}`);
  return { columns: from[1].trim(), where, order, limit };
}

function project(row: Row, columns: string): Row {
  const compact = columns.replace(/\s+/g, " ").trim();
  if (compact === "s.*") {
    const copy = { ...row };
    delete copy.match_id;
    delete copy.rubber_sort_order;
    delete copy.category_sort_order;
    return copy;
  }
  if (compact === "u.*") {
    const copy = { ...row };
    delete copy.token;
    return copy;
  }
  if (compact === "*" || compact.startsWith("m.*") || compact.includes(".*")) {
    const copy = { ...row };
    delete copy.rubber_sort_order;
    delete copy.category_sort_order;
    delete copy.token;
    return copy;
  }
  const out: Row = {};
  for (const part of splitTop(compact, ",")) {
    const alias = /^(?:[\w]+\.)?([\w]+)(?:\s+AS\s+([\w]+))?$/i.exec(part);
    if (!alias) throw new Error(`Nieobsługiwana kolumna SQL: ${part}`);
    const name = alias[2] ?? alias[1];
    out[name] = row[name] ?? fieldOf(row, alias[1]);
  }
  return out;
}

function indexBy(rows: Doc[], key: string): Map<string, Doc> {
  const map = new Map<string, Doc>();
  for (const row of rows) map.set(String(row[key]), row);
  return map;
}

async function joined(db: DB, sql: string): Promise<Row[] | null> {
  if (sql.includes("FROM matches m")) {
    const categories = indexBy(await raw(db, "categories"), "id");
    const groups = indexBy(await raw(db, "event_groups"), "id");
    const teams = indexBy(await raw(db, "teams"), "id");
    const tables = indexBy(await raw(db, "court_tables"), "id");
    const users = indexBy(await raw(db, "users"), "id");
    return (await raw(db, "matches")).flatMap((match) => {
      const category = categories.get(String(match.category_id));
      if (!category) return [];
      const group = match.group_id ? groups.get(String(match.group_id)) : undefined;
      const abc = match.team_abc_id ? teams.get(String(match.team_abc_id)) : undefined;
      const xyz = match.team_xyz_id ? teams.get(String(match.team_xyz_id)) : undefined;
      const table = match.table_id ? tables.get(String(match.table_id)) : undefined;
      const referee = match.referee_id ? users.get(String(match.referee_id)) : undefined;
      return [{
        ...strip(match),
        category_name: category.name,
        group_code: group?.code ?? null,
        abc_name: abc?.display_name ?? null,
        xyz_name: xyz?.display_name ?? null,
        table_name: table?.name ?? null,
        referee_name: referee?.display_name ?? null,
      }];
    });
  }
  if (sql.includes("FROM lineups l JOIN players")) {
    const players = indexBy(await raw(db, "players"), "id");
    return (await raw(db, "lineups")).flatMap((lineup) => {
      const player = players.get(String(lineup.player_id));
      if (!player) return [];
      return [{ ...strip(lineup), first_name: player.first_name, last_name: player.last_name }];
    });
  }
  if (sql.includes("FROM sets s JOIN rubbers")) {
    const rubbers = indexBy(await raw(db, "rubbers"), "id");
    return (await raw(db, "sets")).flatMap((set) => {
      const rubber = rubbers.get(String(set.rubber_id));
      if (!rubber) return [];
      return [{ ...strip(set), match_id: rubber.match_id, rubber_sort_order: rubber.sort_order }];
    });
  }
  if (sql.includes("FROM event_groups g JOIN group_memberships")) {
    const groups = indexBy(await raw(db, "event_groups"), "id");
    return (await raw(db, "group_memberships")).flatMap((membership) => {
      const group = groups.get(String(membership.group_id));
      if (!group) return [];
      return [{
        id: group.id,
        category_id: group.category_id,
        code: group.code,
        status: group.status,
        team_id: membership.team_id,
        draw_position: membership.draw_position,
      }];
    });
  }
  if (sql.includes("FROM event_groups g JOIN categories")) {
    const categories = indexBy(await raw(db, "categories"), "id");
    return (await raw(db, "event_groups")).flatMap((group) => {
      const category = categories.get(String(group.category_id));
      if (!category) return [];
      return [{ ...strip(group), category_name: category.name, category_sort_order: category.sort_order }];
    });
  }
  if (sql.includes("FROM teams t JOIN schools")) {
    const schools = indexBy(await raw(db, "schools"), "id");
    return (await raw(db, "teams")).flatMap((team) => {
      const school = schools.get(String(team.school_id));
      if (!school) return [];
      return [{ ...strip(team), school_name: school.name, sort_order: school.sort_order }];
    });
  }
  if (sql.includes("FROM audit_log")) {
    const users = indexBy(await raw(db, "users"), "id");
    return (await raw(db, "audit_log")).map((entry) => {
      const actor = entry.actor_id ? users.get(String(entry.actor_id)) : undefined;
      return { ...strip(entry), display_name: actor?.display_name ?? null };
    });
  }
  if (sql.includes("FROM sessions s JOIN users")) {
    const users = indexBy(await raw(db, "users"), "id");
    return (await raw(db, "sessions")).flatMap((session) => {
      const user = users.get(String(session.user_id));
      if (!user) return [];
      return [{ ...strip(user), token: session.token }];
    });
  }
  if (sql.includes(" JOIN ")) throw new Error(`Nieobsługiwane złączenie SQL: ${sql}`);
  return null;
}

async function sourceRows(db: DB, sql: string): Promise<Row[]> {
  const rows = await joined(db, sql);
  if (rows) return rows;
  const from = /FROM\s+(\w+)/i.exec(sql);
  if (!from) throw new Error(`Nieobsługiwane zapytanie SQL: ${sql}`);
  return (await raw(db, from[1])).map(strip);
}

async function playerScored(db: DB, playerId: string): Promise<Row[]> {
  const lineups = (await raw(db, "lineups")).filter((lineup) => lineup.player_id === playerId);
  const rubbers = await raw(db, "rubbers");
  const sets = await raw(db, "sets");
  for (const lineup of lineups) {
    const rubberIds = new Set(rubbers.filter((rubber) => rubber.match_id === lineup.match_id).map((rubber) => rubber.id));
    if (sets.some((set) => rubberIds.has(set.rubber_id) && set.points_abc != null)) return [{ player_id: playerId }];
  }
  return [];
}

async function selectRows(db: DB, sql: string, params: unknown[]): Promise<Row[]> {
  if (sql.includes("JOIN sets s ON 1=1")) return playerScored(db, String(params[0]));
  const parts = parseSelect(sql);
  let rows = (await sourceRows(db, sql)).filter((row) => rowMatches(row, parts.where, params));
  const compact = parts.columns.replace(/\s+/g, " ").trim();
  const count = /^COUNT\(\*\) AS (\w+)$/i.exec(compact);
  if (count) return [{ [count[1]]: rows.length }];
  const max = /^MAX\((\w+)\) AS (\w+)$/i.exec(compact);
  if (max) {
    let best: number | null = null;
    for (const row of rows) {
      const value = row[max[1]];
      if (typeof value === "number" && (best == null || value > best)) best = value;
    }
    return [{ [max[2]]: best }];
  }
  if (parts.order) rows = [...rows].sort(compareRows(parts.order));
  if (parts.limit != null) rows = rows.slice(0, parts.limit);
  return rows.map((row) => project(row, parts.columns));
}

async function insertRow(db: DB, sql: string, params: unknown[]): Promise<void> {
  const parsed = /^INSERT INTO (\w+) \((.+)\) VALUES \((.+)\)$/i.exec(sql);
  if (!parsed) throw new Error(`Nieobsługiwany zapis SQL: ${sql}`);
  const cursor: Cursor = { i: 0 };
  const fields: Row = {};
  const columns = splitTop(parsed[2], ",");
  const values = splitTop(parsed[3], ",");
  columns.forEach((column, index) => {
    fields[column] = evalExpr(values[index] ?? "NULL", {}, params, cursor);
  });
  const doc: Doc = { ...fields, _id: documentId(parsed[1], fields) };
  await tableOf(db, parsed[1]).insertOne(doc, opt());
}

async function updateRows(db: DB, sql: string, params: unknown[]): Promise<void> {
  if (sql.includes("SELECT MIN(sort_order)")) {
    const matchId = params[0];
    const pending = (await raw(db, "rubbers")).filter((rubber) => rubber.match_id === matchId && rubber.status === "PENDING");
    if (pending.length === 0) return;
    const min = Math.min(...pending.map((rubber) => Number(rubber.sort_order)));
    for (const rubber of pending) {
      if (rubber.sort_order === min) await tableOf(db, "rubbers").updateOne({ _id: rubber._id }, { $set: { status: "IN_PROGRESS" } }, opt());
    }
    return;
  }
  const parsed = /^UPDATE (\w+) SET (.+) WHERE (.+)$/i.exec(sql);
  if (!parsed) throw new Error(`Nieobsługiwana aktualizacja SQL: ${sql}`);
  const probe: Cursor = { i: 0 };
  for (const assignment of splitTop(parsed[2], ",")) {
    const eq = assignment.indexOf("=");
    evalExpr(assignment.slice(eq + 1).trim(), {}, params, probe);
  }
  const whereParams = params.slice(probe.i);
  const docs = (await raw(db, parsed[1])).filter((doc) => rowMatches(strip(doc), parsed[3], whereParams));
  for (const doc of docs) {
    const cursor: Cursor = { i: 0 };
    const next: Row = {};
    for (const assignment of splitTop(parsed[2], ",")) {
      const eq = assignment.indexOf("=");
      const field = assignment.slice(0, eq).trim();
      next[field] = evalExpr(assignment.slice(eq + 1).trim(), doc, params, cursor);
    }
    await tableOf(db, parsed[1]).updateOne({ _id: doc._id }, { $set: next }, opt());
  }
}

async function removeDocs(db: DB, table: string, docs: Doc[]): Promise<void> {
  if (docs.length === 0) return;
  await tableOf(db, table).deleteMany({ _id: { $in: docs.map((doc) => doc._id) } }, opt());
  await cascade(db, table, docs);
}

async function cascade(db: DB, table: string, docs: Doc[]): Promise<void> {
  const ids = new Set<unknown>(docs.map((doc) => (typeof doc.id === "string" ? doc.id : doc._id)));
  if (table === "schools") {
    const teams = (await raw(db, "teams")).filter((team) => ids.has(team.school_id));
    await removeDocs(db, "teams", teams);
  } else if (table === "teams") {
    const players = (await raw(db, "players")).filter((player) => ids.has(player.team_id));
    const memberships = (await raw(db, "group_memberships")).filter((membership) => ids.has(membership.team_id));
    await removeDocs(db, "players", players);
    await removeDocs(db, "group_memberships", memberships);
  } else if (table === "players") {
    const lineups = (await raw(db, "lineups")).filter((lineup) => ids.has(lineup.player_id));
    await removeDocs(db, "lineups", lineups);
  } else if (table === "matches") {
    const lineups = (await raw(db, "lineups")).filter((lineup) => ids.has(lineup.match_id));
    const rubbers = (await raw(db, "rubbers")).filter((rubber) => ids.has(rubber.match_id));
    await removeDocs(db, "lineups", lineups);
    await removeDocs(db, "rubbers", rubbers);
  } else if (table === "rubbers") {
    const sets = (await raw(db, "sets")).filter((set) => ids.has(set.rubber_id));
    await removeDocs(db, "sets", sets);
  } else if (table === "event_groups") {
    const memberships = (await raw(db, "group_memberships")).filter((membership) => ids.has(membership.group_id));
    const resolutions = (await raw(db, "ranking_resolutions")).filter((resolution) => ids.has(resolution.group_id));
    const matches = (await raw(db, "matches")).filter((match) => ids.has(match.group_id));
    await removeDocs(db, "group_memberships", memberships);
    await removeDocs(db, "ranking_resolutions", resolutions);
    await removeDocs(db, "matches", matches);
  }
}

async function deleteRows(db: DB, sql: string, params: unknown[]): Promise<void> {
  const parsed = /^DELETE FROM (\w+)(?: WHERE (.+))?$/i.exec(sql);
  if (!parsed) throw new Error(`Nieobsługiwane usuwanie SQL: ${sql}`);
  const docs = (await raw(db, parsed[1])).filter((doc) => rowMatches(strip(doc), parsed[2] ?? "", params));
  await removeDocs(db, parsed[1], docs);
}

export async function all<T = Row>(db: DB, sql: string, ...params: unknown[]): Promise<T[]> {
  return selectRows(db, normalize(sql), params) as Promise<T[]>;
}

export async function get<T = Row>(db: DB, sql: string, ...params: unknown[]): Promise<T | undefined> {
  const rows = await selectRows(db, normalize(sql), params);
  return rows[0] as T | undefined;
}

export async function run(db: DB, sql: string, ...params: unknown[]): Promise<void> {
  const text = normalize(sql);
  if (text.startsWith("INSERT ")) await insertRow(db, text, params);
  else if (text.startsWith("UPDATE ")) await updateRows(db, text, params);
  else if (text.startsWith("DELETE ")) await deleteRows(db, text, params);
  else throw new Error(`Nieobsługiwane polecenie SQL: ${text}`);
}

export function nowIso(): string {
  return new Date().toISOString();
}
