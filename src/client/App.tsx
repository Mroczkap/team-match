import { createContext, useContext, useEffect, useState } from "react";
import { NavLink, Navigate, Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { api, roleLabel, setToken, type User } from "./api";
import { Audit, Competition, Dashboard, DrawPage, Setup, Teams } from "./organize";
import { PrintProtocol } from "./Print";
import { Protocol } from "./Protocol";
import { PublicBoard } from "./Public";
import { ToastProvider, useToast } from "./bits";

type SessionValue = { user: User | null; setUser: (user: User | null) => void };
const Session = createContext<SessionValue>({ user: null, setUser: () => undefined });
export function useSession() {
  return useContext(Session);
}

const links = [
  ["", "Pulpit"],
  ["ustawienia", "Ustawienia"],
  ["druzyny", "Drużyny"],
  ["losowanie", "Losowanie"],
  ["tabele", "Tabele"],
  ["drabinka", "Drabinka"],
  ["klasyfikacja", "Klasyfikacja"],
  ["dziennik", "Dziennik"],
] as const;

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    api<{ user: User | null }>("/api/auth/me")
      .then((result) => setUser(result.user))
      .catch(() => setUser(null))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return <main className="public"><p>Ładowanie turnieju…</p></main>;

  return (
    <ToastProvider>
      <Session.Provider value={{ user, setUser }}>
      <Routes>
        <Route path="/" element={<PublicBoard />} />
        <Route path="/logowanie" element={<Login />} />
        <Route path="/protokol/:id" element={<PrintProtocol />} />
        <Route path="/app" element={<Shell />}>
          <Route index element={<Dashboard />} />
          <Route path="ustawienia" element={<Setup />} />
          <Route path="druzyny" element={<Teams />} />
          <Route path="losowanie" element={<DrawPage />} />
          <Route path="mecz/:id" element={<Protocol />} />
          <Route path="tabele" element={<Competition view="tables" />} />
          <Route path="drabinka" element={<Competition view="bracket" />} />
          <Route path="klasyfikacja" element={<Competition view="ranking" />} />
          <Route path="dziennik" element={<Audit />} />
        </Route>
      </Routes>
      </Session.Provider>
    </ToastProvider>
  );
}

function Shell() {
  const { user, setUser } = useSession();
  const navigate = useNavigate();
  if (!user) return <Navigate to="/logowanie" replace />;
  const visible = links.filter(([path]) => path !== "dziennik" || user.role === "ADMIN" || user.role === "HEAD_REFEREE");

  return (
    <div className="shell">
      <aside className="nav">
        <div className="brand">
          <div className="mark" />
          <div>
            <b>TTS</b>
            <span>ABC–XYZ</span>
          </div>
        </div>
        <nav>
          {visible.map(([path, label]) => (
            <NavLink key={path || "home"} to={path ? `/app/${path}` : "/app"} end={path === ""}>
              {label}
            </NavLink>
          ))}
          <NavLink to="/">Tablica</NavLink>
        </nav>
        <div className="who">
          <div>
            <strong>{user.displayName}</strong>
            <div className="muted">{roleLabel(user.role)}</div>
          </div>
          <button
            className="btn ghost"
            type="button"
            onClick={() => {
              void api("/api/auth/logout", { method: "POST" }).finally(() => {
                setToken(null);
                setUser(null);
                navigate("/");
              });
            }}
          >
            Wyloguj
          </button>
        </div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}

function Login() {
  const { user, setUser } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("admin123");
  if (user) return <Navigate to="/app" replace />;

  async function submit(nextUser = username, nextPassword = password) {
    try {
      const result = await api<{ token: string; user: User }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: nextUser, password: nextPassword }),
      });
      setToken(result.token);
      setUser(result.user);
      navigate("/app");
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : "Logowanie nie powiodło się", "error");
    }
  }

  const demos = [
    ["admin", "admin123", "Administrator"],
    ["glowny", "glowny123", "Sędzia główny"],
    ["sedzia1", "sedzia1123", "Sędzia"],
  ] as const;

  return (
    <main className="login">
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="kicker">Panel organizatora</p>
        <h1>Wejście na turniej</h1>
        <p className="muted">Lokalne konto hali. Hasła demonstracyjne są widoczne, bo to narzędzie na jedną salę.</p>
        <label className="field">
          Login
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
        </label>
        <label className="field">
          Hasło
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete="current-password" />
        </label>
        <button className="btn" type="submit">Zaloguj</button>
        <div className="actions">
          {demos.map(([login, pass, label]) => (
            <button key={login} className="btn ghost small" type="button" onClick={() => void submit(login, pass)}>
              {label}
            </button>
          ))}
        </div>
      </form>
    </main>
  );
}
