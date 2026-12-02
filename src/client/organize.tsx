import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  downloadCsv,
  formatWhen,
  labelStatus,
  placeLabel,
  playerName,
  teamLabel,
  type Bundle,
  type MatchSummary,
  type Structure,
  type Tournament,
} from "./api";
import { useSession } from "./App";
import { Banner, Empty, messageOf, useToast } from "./bits";

type HallTable = { id: string; name: string; occupied: boolean; match: MatchSummary | null };

type Overview = {
  tournament: Tournament | null;
  categories: Array<{ id: string; name: string; status: string; matchesTotal: number; matchesDone: number }>;
  counts: { schools: number; teams: number; players: number; tables: number };
  active: MatchSummary[];
  queue: MatchSummary[];
  tables: HallTable[];
};

function useLoader<T>(load: () => Promise<T>) {
  const toast = useToast();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    load()
      .then((value) => {
        if (alive) {
          setData(value);
          setError(null);
        }
      })
      .catch((caught) => {
        if (!alive) return;
        const message = messageOf(caught);
        setError(message);
        toast(message, "error");
      });
    return () => {
      alive = false;
    };
  }, [tick]);
  return { data, error, setError, reload: () => setTick((value) => value + 1) };
}

export function Dashboard() {
  const { user } = useSession();
  const toast = useToast();
  const { data, reload } = useLoader(() => api<Overview>("/api/tournament"));
  const [starting, setStarting] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(reload, 8000);
    return () => window.clearInterval(timer);
  }, [reload]);
  const tournament = data?.tournament;
  const canStart = user?.role === "ADMIN" || user?.role === "HEAD_REFEREE" || user?.role === "REFEREE";

  function start(match: MatchSummary, tableId: string) {
    setStarting(match.id);
    void api(`/api/matches/${match.id}/start`, { method: "POST", body: JSON.stringify({ expectedVersion: match.version, tableId }) })
      .then(() => {
        toast("Mecz wystartował na wybranym stole.");
        reload();
      })
      .catch((caught) => toast(messageOf(caught), "error"))
      .finally(() => setStarting(null));
  }

  return (
    <section>
      <header className="page-head">
        <div>
          <p className="kicker">Pulpit</p>
          <h1>{tournament?.name ?? "Nowy turniej"}</h1>
        </div>
        <span className="badge">{tournament ? labelStatus(tournament.status) : "brak danych"}</span>
      </header>
      <div className="grid stats">
        <article className="card stat"><span className="muted">Szkoły</span><strong>{data?.counts.schools ?? 0}</strong></article>
        <article className="card stat"><span className="muted">Drużyny</span><strong>{data?.counts.teams ?? 0}</strong></article>
        <article className="card stat"><span className="muted">Zawodnicy</span><strong>{data?.counts.players ?? 0}</strong></article>
        <article className="card stat"><span className="muted">Stoły</span><strong>{data?.counts.tables ?? 0}</strong></article>
      </div>
      <article className="card" style={{ marginTop: 14 }}>
        <h2>Stoły</h2>
        {(data?.tables.length ?? 0) === 0 ? <Empty>Brak stołów w turnieju.</Empty> : data?.tables.map((table) => (
          <HallRow key={table.id} table={table} />
        ))}
      </article>
      <article className="card" style={{ marginTop: 14 }}>
        <h2>Do startu</h2>
        <p className="muted">Wybierz wolny stół i puść mecz. Kolejność jest dowolna.</p>
        {(data?.queue.length ?? 0) === 0 ? <Empty>Brak meczów gotowych do startu.</Empty> : data?.queue.map((match) => (
          <QueueRow key={match.id} match={match} tables={(data?.tables ?? []).filter((table) => !table.occupied)} canStart={canStart} starting={starting === match.id} onStart={start} />
        ))}
      </article>
      <div className="grid cards" style={{ marginTop: 14 }}>
        <article className="card">
          <h2>Teraz na sali</h2>
          {(data?.active.length ?? 0) === 0 ? <Empty>Żaden mecz nie jest w toku.</Empty> : data?.active.map((match) => <MatchLine key={match.id} match={match} />)}
        </article>
        <article className="card">
          <h2>Kategorie</h2>
          {data?.categories.map((category) => (
            <p key={category.id}>
              <strong>{category.name}</strong>
              <span className="muted"> · {category.matchesDone}/{category.matchesTotal} meczów · {labelStatus(category.status)}</span>
            </p>
          ))}
          <div className="actions">
            <button className="btn ghost small" type="button" onClick={() => void downloadCsv("/api/export/matches.csv", "mecze.csv")}>Mecze CSV</button>
            <button className="btn ghost small" type="button" onClick={() => void downloadCsv("/api/export/standings.csv", "tabele.csv")}>Tabele CSV</button>
            <button className="btn ghost small" type="button" onClick={() => void downloadCsv("/api/export/ranking.csv", "klasyfikacja.csv")}>Klasyfikacja CSV</button>
          </div>
        </article>
      </div>
    </section>
  );
}

function HallRow({ table }: { table: HallTable }) {
  const match = table.occupied ? table.match : null;
  const pair = match?.players?.now;
  return (
    <div className="table-hall">
      <strong>{table.name}</strong>
      <span>
        <span className={table.occupied ? "badge live" : "badge"}>{table.occupied ? "zajęty" : "wolny"}</span>
        {match && pair ? <span className="pair-title">{pair.abc.slot}–{pair.xyz.slot} · {playerName(pair.abc)} — {playerName(pair.xyz)}</span> : null}
        {match ? <span className="muted">{teamLabel(match.teamABC, match.sourceABC)} — {teamLabel(match.teamXYZ, match.sourceXYZ)} · {match.categoryName}</span> : <span className="muted">Stół czeka na mecz.</span>}
      </span>
      {match ? <Link className="btn ghost small" to={`/app/mecz/${match.id}`}>Protokół</Link> : <span />}
    </div>
  );
}

function QueueRow({
  match,
  tables,
  canStart,
  starting,
  onStart,
}: {
  match: MatchSummary;
  tables: HallTable[];
  canStart: boolean;
  starting: boolean;
  onStart: (match: MatchSummary, tableId: string) => void;
}) {
  const [tableId, setTableId] = useState(tables[0]?.id ?? "");
  useEffect(() => {
    if (!tables.some((table) => table.id === tableId)) setTableId(tables[0]?.id ?? "");
  }, [tables, tableId]);
  const pair = match.players?.now;
  return (
    <div className="table-hall">
      <strong>{match.groupCode ? `Grupa ${match.groupCode}` : match.label ?? "Mecz"}</strong>
      <span>
        {pair ? <span className="pair-title">{pair.abc.slot}–{pair.xyz.slot} · {playerName(pair.abc)} — {playerName(pair.xyz)}</span> : null}
        <span className="muted">{teamLabel(match.teamABC, match.sourceABC)} — {teamLabel(match.teamXYZ, match.sourceXYZ)} · {match.categoryName}</span>
      </span>
      <span className="actions">
        <select value={tableId} onChange={(event) => setTableId(event.target.value)} disabled={tables.length === 0}>
          {tables.length === 0 ? <option value="">brak wolnego stołu</option> : tables.map((table) => <option key={table.id} value={table.id}>{table.name}</option>)}
        </select>
        <button className="btn small" type="button" disabled={!canStart || !tableId || starting} onClick={() => onStart(match, tableId)}>Start</button>
      </span>
    </div>
  );
}

function MatchLine({ match }: { match: MatchSummary }) {
  const score = match.scoreABC == null ? "–" : `${match.scoreABC}:${match.scoreXYZ}`;
  const pair = match.players?.now;
  return (
    <Link className="match-row" to={`/app/mecz/${match.id}`}>
      <span className="muted">{match.tableName ?? match.groupCode ?? match.label ?? "mecz"}</span>
      <span>
        {pair ? <span className="pair-title">{pair.abc.slot}–{pair.xyz.slot} · {playerName(pair.abc)} — {playerName(pair.xyz)}</span> : null}
        <span className="muted">{teamLabel(match.teamABC, match.sourceABC)} — {teamLabel(match.teamXYZ, match.sourceXYZ)}</span>
      </span>
      <strong className="score">{score}</strong>
    </Link>
  );
}

type SetupForm = {
  name: string;
  date: string;
  categories: Array<{ name: string; teamCount: number }>;
  groupCount: 1 | 2 | 4;
  setsFormat: 1 | 3 | 5;
  teamMatchLength: 3 | 5 | 7 | 9;
  playersPerTeam: number;
  classificationMatches: boolean;
  slotMinutes: number;
  publishPlayerNames: boolean;
  enterSetPoints: boolean;
  dayStart: string;
  stageBreakMinutes: number;
  tableCount: number;
  schoolNames: string;
};

const sequences: Record<3 | 5 | 7 | 9, string> = {
  3: "A–X, B–Y, C–Z tylko przy remisie. Do dwóch wygranych.",
  5: "A–X, B–Y, C–Z, potem A–Y, a przy remisie B–X. Do trzech wygranych.",
  7: "Siedem gier do czterech wygranych. Ostatnia, A–Z, tylko przy remisie.",
  9: "Wszystkie dziewięć zestawień do pięciu wygranych. Ostatnia, C–Y, tylko przy remisie.",
};

function defaultForm(): SetupForm {
  return {
    name: "TTS TOP 10 GT 2026",
    date: "2026-12-09",
    categories: [
      { name: "Klasy I–VI", teamCount: 10 },
      { name: "Klasy VII–VIII", teamCount: 8 },
    ],
    groupCount: 2,
    setsFormat: 3,
    teamMatchLength: 5,
    playersPerTeam: 3,
    classificationMatches: true,
    slotMinutes: 35,
    publishPlayerNames: true,
    enterSetPoints: true,
    dayStart: "09:00",
    stageBreakMinutes: 15,
    tableCount: 8,
    schoolNames: "",
  };
}

export function Setup() {
  const { user } = useSession();
  const toast = useToast();
  const { data, reload } = useLoader(() => api<Structure>("/api/structure"));
  const [form, setForm] = useState<SetupForm>(defaultForm);
  const locked = (data?.groups.length ?? 0) > 0;
  const admin = user?.role === "ADMIN";

  useEffect(() => {
    if (!data?.tournament) return;
    const rules = data.tournament.rules;
    setForm((current) => ({
      ...current,
      name: data.tournament?.name ?? current.name,
      date: data.tournament?.date ?? current.date,
      categories: data.categories.length > 0
        ? data.categories.map((category) => ({
            name: category.name,
            teamCount: category.team_count ?? (data.teams.filter((team) => team.categoryId === category.id).length || 10),
          }))
        : current.categories,
      groupCount: rules.groupCount,
      setsFormat: rules.setsFormat,
      teamMatchLength: rules.teamMatchLength,
      playersPerTeam: rules.playersPerTeam,
      classificationMatches: rules.classificationMatches,
      slotMinutes: rules.slotMinutes,
      publishPlayerNames: rules.publishPlayerNames,
      enterSetPoints: rules.enterSetPoints !== false,
      dayStart: rules.dayStart,
      stageBreakMinutes: rules.stageBreakMinutes,
      tableCount: data.tables.filter((table) => table.active).length || current.tableCount,
    }));
  }, [data]);

  async function save() {
    try {
      await api("/api/tournament/setup", {
        method: "PUT",
        body: JSON.stringify({
          name: form.name,
          date: form.date,
          categoryNames: form.categories.map((category) => category.name.trim()).filter(Boolean),
          categoryTeamCounts: form.categories.filter((category) => category.name.trim()).map((category) => category.teamCount),
          groupCount: form.groupCount,
          setsFormat: form.setsFormat,
          teamMatchLength: form.teamMatchLength,
          playersPerTeam: Number(form.playersPerTeam),
          classificationMatches: form.classificationMatches,
          slotMinutes: Number(form.slotMinutes),
          publishPlayerNames: form.publishPlayerNames,
          enterSetPoints: form.enterSetPoints,
          dayStart: form.dayStart,
          stageBreakMinutes: Number(form.stageBreakMinutes),
          tableCount: Number(form.tableCount),
        }),
      });
      toast("Konfiguracja zapisana.");
      reload();
    } catch (caught) {
      toast(messageOf(caught), "error");
    }
  }

  async function roster() {
    const lines = form.schoolNames.split("\n").map((name) => name.trim()).filter(Boolean);
    try {
      await api("/api/tournament/roster", {
        method: "POST",
        body: JSON.stringify({
          replace: true,
          categoryCounts: form.categories.filter((category) => category.name.trim()).map((category) => category.teamCount),
          schoolNames: lines,
        }),
      });
      toast("Składy utworzone. Nazwiska można poprawić w zakładce Drużyny.");
      reload();
    } catch (caught) {
      toast(messageOf(caught), "error");
    }
  }

  return (
    <section>
      <header className="page-head">
        <div>
          <p className="kicker">Format</p>
          <h1>Ustawienia</h1>
        </div>
      </header>
      {locked ? <Banner>Losowanie jest zatwierdzone. Format odblokujesz, cofając losowanie przed wynikami.</Banner> : null}
      <div className="grid cards">
        <article className="card grid">
          <label className="field">Nazwa<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <label className="field">Data<input type="date" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label>
          <div className="grid">
            {form.categories.map((category, index) => (
              <div className="row category-row" key={`${index}-${form.categories.length}`}>
                <label className="field grow">Kategoria<input value={category.name} onChange={(event) => setForm({ ...form, categories: form.categories.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item) })} /></label>
                <label className="field narrow">Drużyny<input type="number" min={form.groupCount} max={32} value={category.teamCount} onChange={(event) => setForm({ ...form, categories: form.categories.map((item, itemIndex) => itemIndex === index ? { ...item, teamCount: Number(event.target.value) } : item) })} /></label>
                {form.categories.length > 1 ? <button className="btn ghost small" type="button" onClick={() => setForm({ ...form, categories: form.categories.filter((_, itemIndex) => itemIndex !== index) })}>Usuń</button> : null}
              </div>
            ))}
            <button className="btn ghost" type="button" disabled={form.categories.length >= 4} onClick={() => setForm({ ...form, categories: [...form.categories, { name: "", teamCount: Math.max(8, form.groupCount) }] })}>Dodaj kategorię</button>
          </div>
          <Choice label="Grupy" value={form.groupCount} options={[1, 2, 4]} onChange={(groupCount) => setForm({
            ...form,
            groupCount,
            categories: form.categories.map((category) => ({ ...category, teamCount: Math.max(category.teamCount, groupCount) })),
          })} />
          <Choice label="Sety w grze" value={form.setsFormat} options={[1, 3, 5]} onChange={(setsFormat) => setForm({ ...form, setsFormat })} />
          <Choice label="Gry w meczu drużyn" value={form.teamMatchLength} options={[3, 5, 7, 9]} onChange={(teamMatchLength) => setForm({ ...form, teamMatchLength })} />
          <p className="muted">{sequences[form.teamMatchLength]} {form.enterSetPoints ? "Sety do 11, wygrana dwoma punktami." : "W protokole podajesz tylko wynik setów, na przykład 3:2."}</p>
          <div className="row">
            <label className="field">Zawodników w składzie<input type="number" min={3} max={12} value={form.playersPerTeam} onChange={(event) => setForm({ ...form, playersPerTeam: Number(event.target.value) })} /></label>
            <label className="field">Stoły<input type="number" min={1} max={24} value={form.tableCount} onChange={(event) => setForm({ ...form, tableCount: Number(event.target.value) })} /></label>
          </div>
          <label className="check"><input type="checkbox" checked={form.classificationMatches} onChange={(event) => setForm({ ...form, classificationMatches: event.target.checked })} /> Mecze o miejsca od 5.</label>
          <label className="check"><input type="checkbox" checked={form.enterSetPoints} onChange={(event) => setForm({ ...form, enterSetPoints: event.target.checked })} /> Wpisuj punkty w setach. Wyłączone: w protokole jest sam wynik setów.</label>
          <label className="check"><input type="checkbox" checked={form.publishPlayerNames} onChange={(event) => setForm({ ...form, publishPlayerNames: event.target.checked })} /> Pokazuj imię i nazwisko na tablicy publicznej.</label>
          <button className="btn" type="button" disabled={!admin || locked} onClick={() => void save()}>Zapisz format</button>
        </article>
        <article className="card grid">
          <h2>Drużyny</h2>
          <p className="muted">Każda kategoria ma własną liczbę drużyn. Zapisz format, a potem utwórz składy. Nazwy szkół są wspólne: kategoria bierze tyle pierwszych nazw, ile ma drużyn. Puste nazwiska dostaną placeholdery.</p>
          <label className="field">Nazwy szkół, jedna w wierszu. Puste pole bierze nazwy z listy przykładowej.<textarea value={form.schoolNames} placeholder={"SP 1\nSP 3"} onChange={(event) => setForm({ ...form, schoolNames: event.target.value })} /></label>
          <button className="btn" type="button" disabled={!admin || locked} onClick={() => void roster()}>Utwórz składy</button>
          <button
            className="btn ghost"
            type="button"
            disabled={!admin}
            onClick={() => {
              if (!window.confirm("Załadować turniej demonstracyjny? Obecne dane zostaną zastąpione.")) return;
              void api("/api/tournament/demo", { method: "POST" }).then(() => reload()).catch((caught) => toast(messageOf(caught), "error"));
            }}
          >
            Wczytaj przykład TOP 10
          </button>
          <button
            className="btn danger"
            type="button"
            disabled={!admin}
            onClick={() => {
              if (!window.confirm("Usunąć cały turniej?")) return;
              void api("/api/tournament/reset", { method: "POST" }).then(() => {
                setForm(defaultForm());
                reload();
              }).catch((caught) => toast(messageOf(caught), "error"));
            }}
          >
            Wyczyść turniej
          </button>
        </article>
      </div>
    </section>
  );
}

function Choice<T extends number>({ label, value, options, onChange }: { label: string; value: T; options: T[]; onChange: (value: T) => void }) {
  return (
    <div className="field">
      <span>{label}</span>
      <div className="seg">
        {options.map((option) => (
          <button key={option} type="button" className={option === value ? "on" : ""} onClick={() => onChange(option)}>
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Teams() {
  const toast = useToast();
  const { data, reload } = useLoader(() => api<Structure>("/api/structure"));
  const [categoryId, setCategoryId] = useState("");
  const category = data?.categories.find((item) => item.id === categoryId) ?? data?.categories[0];

  async function savePlayer(player: Structure["players"][number], firstName: string, lastName: string, eligible: boolean) {
    try {
      await api(`/api/players/${player.id}`, { method: "PUT", body: JSON.stringify({ firstName, lastName, eligible }) });
      toast("Zapisano zawodnika.");
      reload();
    } catch (caught) {
      toast(messageOf(caught), "error");
    }
  }

  return (
    <section>
      <header className="page-head">
        <div>
          <p className="kicker">Składy</p>
          <h1>Drużyny i nazwiska</h1>
        </div>
      </header>
      <div className="tabs">
        {data?.categories.map((item) => (
          <button key={item.id} type="button" className={item.id === category?.id ? "on" : ""} onClick={() => setCategoryId(item.id)}>{item.name} · {data.teams.filter((team) => team.categoryId === item.id).length}</button>
        ))}
      </div>
      {!category ? <Empty>Najpierw zapisz kategorie i utwórz składy.</Empty> : null}
      <div className="grid">
        {data?.teams.filter((team) => team.categoryId === category?.id).map((team) => (
          <TeamCard key={team.id} team={team} school={data.schools.find((school) => school.id === team.schoolId)} players={data.players.filter((player) => player.teamId === team.id)} onSave={savePlayer} onChange={reload} onError={(message) => { if (message) toast(message, "error"); }} />
        ))}
      </div>
    </section>
  );
}

function TeamCard({
  team,
  school,
  players,
  onSave,
  onChange,
  onError,
}: {
  team: Structure["teams"][number];
  school: Structure["schools"][number] | undefined;
  players: Structure["players"];
  onSave: (player: Structure["players"][number], firstName: string, lastName: string, eligible: boolean) => Promise<void>;
  onChange: () => void;
  onError: (value: string | null) => void;
}) {
  const [name, setName] = useState(school?.name ?? team.displayName);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  useEffect(() => setName(school?.name ?? team.displayName), [school?.name, team.displayName]);

  return (
    <article className="card">
      <div className="row">
        <label className="field grow">Szkoła<input value={name} onChange={(event) => setName(event.target.value)} /></label>
        <button className="btn small" type="button" onClick={() => void api(`/api/schools/${team.schoolId}`, { method: "PUT", body: JSON.stringify({ name }) }).then(onChange).catch((caught) => onError(messageOf(caught)))}>Zmień nazwę</button>
      </div>
      <div className="table-wrap" style={{ marginTop: 10 }}>
        <table className="data">
          <thead><tr><th>Imię</th><th>Nazwisko</th><th>Gra</th><th></th></tr></thead>
          <tbody>
            {players.map((player) => (
              <PlayerRow key={player.id} player={player} onSave={onSave} onChange={onChange} onError={onError} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <input placeholder="Imię" value={firstName} onChange={(event) => setFirstName(event.target.value)} />
        <input placeholder="Nazwisko" value={lastName} onChange={(event) => setLastName(event.target.value)} />
        <button
          className="btn small"
          type="button"
          onClick={() => {
            void api(`/api/teams/${team.id}/players`, { method: "POST", body: JSON.stringify({ firstName, lastName }) })
              .then(() => {
                setFirstName("");
                setLastName("");
                onChange();
              })
              .catch((caught) => onError(messageOf(caught)));
          }}
        >
          Dodaj
        </button>
      </div>
    </article>
  );
}

function PlayerRow({
  player,
  onSave,
  onChange,
  onError,
}: {
  player: Structure["players"][number];
  onSave: (player: Structure["players"][number], firstName: string, lastName: string, eligible: boolean) => Promise<void>;
  onChange: () => void;
  onError: (value: string | null) => void;
}) {
  const [firstName, setFirstName] = useState(player.firstName);
  const [lastName, setLastName] = useState(player.lastName);
  const [eligible, setEligible] = useState(player.eligible);
  useEffect(() => {
    setFirstName(player.firstName);
    setLastName(player.lastName);
    setEligible(player.eligible);
  }, [player]);
  return (
    <tr>
      <td><input value={firstName} onChange={(event) => setFirstName(event.target.value)} /></td>
      <td><input value={lastName} onChange={(event) => setLastName(event.target.value)} /></td>
      <td><input type="checkbox" checked={eligible} onChange={(event) => setEligible(event.target.checked)} /></td>
      <td className="actions">
        <button className="btn small" type="button" onClick={() => void onSave(player, firstName, lastName, eligible)}>Zapisz</button>
        <button
          className="btn ghost small"
          type="button"
          onClick={() => void api(`/api/players/${player.id}`, { method: "DELETE" }).then(onChange).catch((caught) => onError(messageOf(caught)))}
        >
          Usuń
        </button>
      </td>
    </tr>
  );
}

type Assignment = { teamId: string; groupCode: string; position: number };

export function DrawPage() {
  const { user } = useSession();
  const toast = useToast();
  const { data, reload } = useLoader(() => api<Structure>("/api/structure"));
  const [categoryId, setCategoryId] = useState("");
  const [seed, setSeed] = useState("20261209");
  const [draft, setDraft] = useState<Assignment[] | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const category = data?.categories.find((item) => item.id === categoryId) ?? data?.categories[0];
  const canDraw = user?.role === "ADMIN" || user?.role === "HEAD_REFEREE";
  const existing = data?.groups.filter((group) => group.categoryId === category?.id) ?? [];
  const codes = data?.tournament?.rules.groupCount === 4 ? ["A", "B", "C", "D"] : data?.tournament?.rules.groupCount === 1 ? ["A"] : ["A", "B"];
  const names = new Map(data?.teams.map((team) => [team.id, team.displayName]));

  function move(teamId: string, groupCode: string) {
    setDraft((current) => {
      if (!current) return current;
      const next = current.map((item) => (item.teamId === teamId ? { ...item, groupCode, position: 99 } : item));
      return codes.flatMap((code) => next.filter((item) => item.groupCode === code).map((item, index) => ({ ...item, position: index + 1 })));
    });
  }

  return (
    <section>
      <header className="page-head">
        <div>
          <p className="kicker">Grupy</p>
          <h1>Losowanie</h1>
        </div>
      </header>
      <div className="tabs">
        {data?.categories.map((item) => (
          <button key={item.id} type="button" className={item.id === category?.id ? "on" : ""} onClick={() => { setCategoryId(item.id); setDraft(null); }}>{item.name}</button>
        ))}
      </div>
      {existing.length > 0 ? (
        <article className="card">
          <p>Losowanie tej kategorii jest zatwierdzone. Można je cofnąć tylko zanim pojawią się wyniki.</p>
          <div className="columns">
            {existing.map((group) => (
              <div key={group.id} className="group-col">
                <h3>Grupa {group.code}</h3>
                {group.teams.sort((left, right) => left.position - right.position).map((member) => (
                  <div key={member.teamId} className="team-chip"><span>{member.position}</span><span>{names.get(member.teamId)}</span><span /></div>
                ))}
              </div>
            ))}
          </div>
          <button
            className="btn danger"
            type="button"
            disabled={user?.role !== "ADMIN" || !category}
            onClick={() => {
              if (!category || !window.confirm("Cofnąć losowanie tej kategorii?")) return;
              void api(`/api/categories/${category.id}/draw/rollback`, { method: "POST" }).then(() => { toast("Losowanie cofnięte."); reload(); }).catch((caught) => toast(messageOf(caught), "error"));
            }}
          >
            Cofnij losowanie
          </button>
        </article>
      ) : (
        <article className="card grid">
          <div className="row">
            <label className="field">Ziarno losowania<input value={seed} onChange={(event) => setSeed(event.target.value)} /></label>
            <button
              className="btn"
              type="button"
              disabled={!canDraw || !category}
              onClick={() => {
                if (!category) return;
                void api<{ assignments: Assignment[] }>(`/api/categories/${category.id}/draw/preview`, { method: "POST", body: JSON.stringify({ seed: seed === "" ? null : Number(seed) }) })
                  .then((result) => setDraft(result.assignments))
                  .catch((caught) => toast(messageOf(caught), "error"));
              }}
            >
              Losuj
            </button>
            <button
              className="btn"
              type="button"
              disabled={!canDraw || !category || !draft}
              onClick={() => {
                if (!category || !draft) return;
                void api(`/api/categories/${category.id}/draw/confirm`, { method: "POST", body: JSON.stringify({ assignments: draft }) })
                  .then(() => { toast("Losowanie zatwierdzone. Mecze można puszczać na stołach."); setDraft(null); reload(); })
                  .catch((caught) => toast(messageOf(caught), "error"));
              }}
            >
              Zatwierdź
            </button>
          </div>
          <p className="muted">Przeciągnij drużynę do innej grupy albo zmień kolejność strzałkami. Zatwierdzenie tworzy mecze i nie kasuje późniejszych wyników, bo jest możliwe tylko raz.</p>
          <div className="columns">
            {codes.map((code) => (
              <div
                key={code}
                className="group-col"
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => { if (drag) move(drag, code); }}
              >
                <h3>Grupa {code}</h3>
                {(draft ?? []).filter((item) => item.groupCode === code).sort((left, right) => left.position - right.position).map((item, index, list) => (
                  <div key={item.teamId} className="team-chip" draggable onDragStart={() => setDrag(item.teamId)}>
                    <span>{item.position}</span>
                    <span>{names.get(item.teamId) ?? item.teamId}</span>
                    <span className="actions">
                      <button className="btn ghost small" type="button" disabled={index === 0} onClick={() => setDraft(swap(draft ?? [], item.teamId, list[index - 1]?.teamId))}>↑</button>
                      <button className="btn ghost small" type="button" disabled={index === list.length - 1} onClick={() => setDraft(swap(draft ?? [], item.teamId, list[index + 1]?.teamId))}>↓</button>
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </article>
      )}
    </section>
  );
}

function swap(items: Assignment[], leftId?: string, rightId?: string) {
  if (!leftId || !rightId) return items;
  const left = items.find((item) => item.teamId === leftId);
  const right = items.find((item) => item.teamId === rightId);
  if (!left || !right) return items;
  return items.map((item) => {
    if (item.teamId === leftId) return { ...item, position: right.position };
    if (item.teamId === rightId) return { ...item, position: left.position };
    return item;
  });
}

export function Competition({ view }: { view: "tables" | "bracket" | "ranking" }) {
  const { user } = useSession();
  const toast = useToast();
  const { data, reload } = useLoader(async () => {
    const structure = await api<Structure>("/api/structure");
    const bundles = await Promise.all(structure.categories.map(async (category) => [category.id, await api<Bundle>(`/api/categories/${category.id}/bundle`)] as const));
    return { structure, bundles: new Map(bundles) };
  });
  const [categoryId, setCategoryId] = useState("");
  const [reason, setReason] = useState("Decyzja sędziego głównego");
  const [order, setOrder] = useState<string[]>([]);
  const category = data?.structure.categories.find((item) => item.id === categoryId) ?? data?.structure.categories[0];
  const bundle = category ? data?.bundles.get(category.id) : undefined;
  const canDecide = user?.role === "ADMIN" || user?.role === "HEAD_REFEREE";
  const title = view === "tables" ? "Tabele" : view === "bracket" ? "Drabinka" : "Klasyfikacja";

  return (
    <section>
      <header className="page-head"><div><p className="kicker">Wyniki</p><h1>{title}</h1></div></header>
      <div className="tabs">
        {data?.structure.categories.map((item) => (
          <button key={item.id} type="button" className={item.id === category?.id ? "on" : ""} onClick={() => setCategoryId(item.id)}>{item.name}</button>
        ))}
      </div>
      {view === "tables" && bundle?.groups.map((group) => {
        const open = group.standings.rows.filter((row) => !row.decided);
        const bandKey = open[0] ? `${open[0].placeFrom}-${open[0].placeTo}` : "";
        const band = open.filter((row) => `${row.placeFrom}-${row.placeTo}` === bandKey);
        const shown = order.length === band.length && band.every((row) => order.includes(row.teamId)) ? order : band.map((row) => row.teamId);
        return (
          <article key={group.id} className="card" style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2>Grupa {group.code}</h2>
              <span className="badge">{group.standings.provisional ? "kolejność prowizoryczna" : labelStatus(group.status)}</span>
            </div>
            {group.standings.needsReferee ? <Banner>Kryteria sportowe nie rozstrzygnęły kolejności. Potrzebna jest decyzja sędziego głównego.</Banner> : null}
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Miejsce</th><th>Drużyna</th><th>M</th><th>Pkt</th><th>Pojedynki</th><th>Sety</th><th>Małe punkty</th><th>Podstawa</th></tr></thead>
                <tbody>
                  {group.standings.rows.map((row) => (
                    <tr key={row.teamId} className={row.advances ? "advance" : ""}>
                      <td>{placeLabel(row.placeFrom, row.placeTo)}</td>
                      <td>{row.teamName}</td>
                      <td>{row.played}</td>
                      <td>{row.classificationPoints}</td>
                      <td>{row.rubbersFor}:{row.rubbersAgainst}</td>
                      <td>{row.setsFor}:{row.setsAgainst}</td>
                      <td>{row.pointsFor}:{row.pointsAgainst}</td>
                      <td>{row.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {group.standings.needsReferee ? (
              <div className="grid" style={{ marginTop: 12 }}>
                {shown.map((teamId, index) => (
                  <div key={teamId} className="row">
                    <strong>{index + 1}. {group.standings.rows.find((row) => row.teamId === teamId)?.teamName}</strong>
                    <button className="btn ghost small" type="button" disabled={index === 0} onClick={() => setOrder(moveId(shown, index, -1))}>Wyżej</button>
                    <button className="btn ghost small" type="button" disabled={index === shown.length - 1} onClick={() => setOrder(moveId(shown, index, 1))}>Niżej</button>
                  </div>
                ))}
                <label className="field">Uzasadnienie<textarea value={reason} onChange={(event) => setReason(event.target.value)} /></label>
                <button className="btn" type="button" disabled={!canDecide} onClick={() => void api(`/api/groups/${group.id}/resolve-tie`, { method: "POST", body: JSON.stringify({ orderedTeamIds: shown, reason }) }).then(() => { toast("Decyzja zapisana."); reload(); }).catch((caught) => toast(messageOf(caught), "error"))}>Zapisz decyzję</button>
              </div>
            ) : null}
            <button className="btn" type="button" style={{ marginTop: 12 }} disabled={!canDecide || group.status === "FINALIZED"} onClick={() => void api(`/api/groups/${group.id}/finalize`, { method: "POST" }).then(() => { toast("Grupa zatwierdzona."); reload(); }).catch((caught) => toast(messageOf(caught), "error"))}>Zatwierdź grupę</button>
            {group.standings.log.length > 0 ? <details><summary>Jak liczona jest kolejność</summary><ul>{group.standings.log.map((line) => <li key={line}>{line}</li>)}</ul></details> : null}
          </article>
        );
      })}
      {view === "bracket" && (
        <div className="grid">
          {(bundle?.bracket.length ?? 0) === 0 ? <Empty>Drabinka powstaje po zatwierdzeniu wszystkich grup. Przy jednej grupie końcowa kolejność jest tabelą grupy.</Empty> : null}
          {[1, 2, 3, 4].map((round) => {
            const matches = bundle?.bracket.filter((match) => match.round === round) ?? [];
            if (matches.length === 0) return null;
            return (
              <article key={round} className="card">
                <h2>Runda {round}</h2>
                {matches.map((match) => <MatchLine key={match.id} match={match} />)}
              </article>
            );
          })}
        </div>
      )}
      {view === "ranking" && (
        <article className="card">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Miejsce</th><th>Drużyna</th><th>Źródło</th></tr></thead>
              <tbody>
                {bundle?.ranking.slots.map((slot) => (
                  <tr key={`${slot.placeFrom}-${slot.teamId ?? slot.source}`}>
                    <td>{placeLabel(slot.placeFrom, slot.placeTo)}</td>
                    <td>{slot.teamName ?? (slot.pending ? "oczekuje" : "—")}</td>
                    <td>{slot.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bundle?.ranking.complete ? <p className="badge ok">Klasyfikacja zamknięta</p> : <p className="muted">Klasyfikacja uzupełni się po zatwierdzeniu grup i meczach drabinki.</p>}
        </article>
      )}
    </section>
  );
}

function moveId(ids: string[], index: number, delta: number) {
  const next = [...ids];
  const [item] = next.splice(index, 1);
  next.splice(index + delta, 0, item);
  return next;
}

export function Audit() {
  const { data } = useLoader(() => api<Array<{ id: string; action: string; reason: string | null; timestamp: string; display_name: string | null; entity_type: string }>>("/api/audit"));
  return (
    <section>
      <header className="page-head"><div><p className="kicker">Ślad</p><h1>Dziennik</h1></div></header>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Czas</th><th>Kto</th><th>Zdarzenie</th><th>Powód</th></tr></thead>
          <tbody>
            {data?.map((entry) => (
              <tr key={entry.id}>
                <td>{formatWhen(entry.timestamp)}</td>
                <td>{entry.display_name ?? "system"}</td>
                <td>{entry.action} · {entry.entity_type}</td>
                <td>{entry.reason ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
