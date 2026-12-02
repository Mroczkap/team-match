import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DB } from "./db.js";
import { AppError } from "./errors.js";
import { all, get, nowIso, run, withTx } from "./db.js";

export type Role = "ADMIN" | "HEAD_REFEREE" | "REFEREE" | "VIEWER";

export type Actor = {
  id: string;
  role: Role;
  username: string;
  displayName: string;
};

type UserRow = {
  id: string;
  username: string;
  password_hash: string;
  role: Role;
  display_name: string;
};

const ROLES = new Set<Role>(["ADMIN", "HEAD_REFEREE", "REFEREE", "VIEWER"]);

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const actual = scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function assertRole(actor: Actor | null, roles: Role[]): asserts actor is Actor {
  if (!actor) throw new AppError(403, "FORBIDDEN", "Wymagane logowanie");
  if (!roles.includes(actor.role)) throw new AppError(403, "FORBIDDEN", "Brak uprawnień do tej operacji");
}

export function assertCanScore(actor: Actor, refereeId: string | null): void {
  if (actor.role === "ADMIN" || actor.role === "HEAD_REFEREE") return;
  if (actor.role === "REFEREE" && (!refereeId || refereeId === actor.id)) return;
  throw new AppError(403, "FORBIDDEN", "Brak uprawnień do zapisu tego meczu");
}

function toActor(row: UserRow): Actor {
  return { id: row.id, role: row.role, username: row.username, displayName: row.display_name };
}

export async function login(db: DB, username: string, password: string): Promise<{ token: string; user: Actor; }> {
  const user = await get<UserRow>(db, "SELECT * FROM users WHERE username = ?", username.trim());
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new AppError(403, "FORBIDDEN", "Nieprawidłowy login albo hasło");
  }
  const token = randomBytes(24).toString("hex");
  await run(db, "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", token, user.id, nowIso());
  return { token, user: toActor(user) };
}

export async function logout(db: DB, token: string | null): Promise<void> {
  if (!token) return;
  await run(db, "DELETE FROM sessions WHERE token = ?", token);
}

export async function actorFromToken(db: DB, token: string | null): Promise<Actor | null> {
  if (!token) return null;
  const row = await get<UserRow>(
    db,
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    token,
  );
  return row ? toActor(row) : null;
}

export async function listUsers(db: DB): Promise<(Omit<Actor, "role"> & { role: Role; })[]> {
  return (await all<UserRow>(db, "SELECT * FROM users ORDER BY username")).map(toActor);
}

export async function createUser(
  db: DB,
  actor: Actor | null,
  input: { username: string; password: string; role: Role; displayName: string },
): Promise<Actor> {
  assertRole(actor, ["ADMIN"]);
  if (!ROLES.has(input.role)) throw new AppError(422, "VALIDATION", "Nieznana rola");
  if (!input.username.trim() || input.password.length < 4 || !input.displayName.trim()) {
    throw new AppError(422, "VALIDATION", "Podaj login, nazwę i hasło o długości co najmniej 4 znaków");
  }
  const id = `user-${input.username.trim().toLowerCase()}`;
  try {
    await run(
      db,
      "INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, ?, ?)",
      id,
      input.username.trim(),
      hashPassword(input.password),
      input.role,
      input.displayName.trim(),
    );
  } catch {
    throw new AppError(422, "VALIDATION", "Taki login już istnieje");
  }
  return { id, username: input.username.trim(), role: input.role, displayName: input.displayName.trim() };
}

export async function ensureDefaultUsers(db: DB): Promise<void> {
  const defaults: Array<{ username: string; password: string; role: Role; displayName: string }> = [
    { username: "admin", password: "admin123", role: "ADMIN", displayName: "Administrator" },
    { username: "glowny", password: "glowny123", role: "HEAD_REFEREE", displayName: "Sędzia główny" },
    { username: "sedzia1", password: "sedzia1123", role: "REFEREE", displayName: "Sędzia stół 1" },
    { username: "sedzia2", password: "sedzia2123", role: "REFEREE", displayName: "Sędzia stół 2" },
  ];
  await withTx(db, async () => {
    for (const user of defaults) {
      const existing = await get(db, "SELECT id FROM users WHERE username = ?", user.username);
      if (existing) continue;
      await run(
        db,
        "INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, ?, ?)",
        `user-${user.username}`,
        user.username,
        hashPassword(user.password),
        user.role,
        user.displayName,
      );
    }
  });
}
