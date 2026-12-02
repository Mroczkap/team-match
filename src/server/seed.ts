import type { Actor } from "./auth.js";
import type { DB } from "./db.js";
import { confirmDraw, generateRoster, previewDraw, resetTournament, saveSetup } from "./manage.js";
import { all } from "./db.js";

const FIRST = ["Adam", "Bartek", "Cezary", "Dawid", "Eryk", "Filip", "Grzegorz", "Hubert", "Igor", "Jakub", "Kacper", "Leon", "Maks", "Nikodem", "Oskar", "Piotr", "Rafał", "Szymon", "Tymon", "Wojciech", "Antoni", "Borys", "Cyprian", "Damian", "Emil", "Franciszek", "Gustaw", "Henryk", "Ignacy", "Jan"];
const LAST = ["Kowalski", "Nowak", "Wiśniewski", "Wójcik", "Kowalczyk", "Kamiński", "Lewandowski", "Zieliński", "Szymański", "Woźniak", "Dąbrowski", "Kozłowski", "Jankowski", "Mazur", "Kwiatkowski", "Krawczyk", "Piotrowski", "Grabowski", "Nowakowski", "Pawłowski", "Michalski", "Adamczyk", "Dudek", "Zając", "Wieczorek", "Jabłoński", "Król", "Majewski", "Olszewski", "Jaworski", "Malinowski", "Pawlak", "Górski", "Rutkowski", "Sikora", "Baran", "Szewczyk", "Ostrowski", "Tomaszewski", "Zalewski"];

const SCHOOLS = [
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
];

function namedPlayer(index: number) {
  return { firstName: FIRST[index % FIRST.length], lastName: LAST[index % LAST.length] };
}

export async function loadDemo(db: DB): Promise<void> {
  const actor: Actor = { id: "user-admin", role: "ADMIN", username: "admin", displayName: "Administrator" };
  await resetTournament(db, actor);
  await saveSetup(db, actor, {
    name: "TTS TOP 10 GT 2026",
    date: "2026-12-09",
    categoryNames: ["Klasy I–VI", "Klasy VII–VIII"],
    groupCount: 2,
    setsFormat: 3,
    teamMatchLength: 5,
    playersPerTeam: 3,
    classificationMatches: true,
    slotMinutes: 35,
    publishPlayerNames: true,
    dayStart: "09:00",
    stageBreakMinutes: 15,
    tableCount: 8,
  });
  await generateRoster(db, actor, {
    replace: true,
    schools: SCHOOLS.map((name, schoolIndex) => ({
      name,
      rosters: [0, 1].map((categoryIndex) =>
        [0, 1, 2].map((playerIndex) => namedPlayer(schoolIndex * 6 + categoryIndex * 3 + playerIndex)),
      ),
    })),
  });
  const categories = await all<{ id: string }>(db, "SELECT id FROM categories ORDER BY sort_order");
  for (const category of categories) {
    const assignments = await previewDraw(db, actor, category.id, 20261209 + categories.indexOf(category));
    await confirmDraw(db, actor, category.id, assignments);
  }
}

export async function tournamentExists(db: DB): Promise<boolean> {
  return Boolean((await all(db, "SELECT id FROM tournaments LIMIT 1")).length);
}
