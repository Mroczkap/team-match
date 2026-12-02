import { existsSync } from "node:fs";
import express from "express";
import { ensureDefaultUsers } from "./server/auth.js";
import { openDatabase } from "./server/db.js";
import { createApp } from "./server/http.js";
import { loadDemo, tournamentExists } from "./server/seed.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const db = await openDatabase();
await ensureDefaultUsers(db);
if (!(await tournamentExists(db))) await loadDemo(db);

const app = createApp(db, express());
export default app;
