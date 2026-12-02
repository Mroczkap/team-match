import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "./api";

export function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : error instanceof Error ? error.message : "Nie udało się wykonać operacji";
}

type ToastTone = "info" | "error";
type ToastItem = { id: number; tone: ToastTone; text: string };

const ToastContext = createContext<(text: string, tone?: ToastTone) => void>(() => undefined);

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const push = useCallback((text: string, tone: ToastTone = "info") => {
    const id = nextId.current;
    nextId.current += 1;
    setItems((current) => [...current, { id, tone, text }]);
    if (tone === "info") {
      window.setTimeout(() => setItems((current) => current.filter((item) => item.id !== id)), 4200);
    }
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={item.tone === "error" ? "toast error" : "toast"} role={item.tone === "error" ? "alert" : "status"}>
            <span>{item.text}</span>
            <button type="button" aria-label="Zamknij" onClick={() => setItems((current) => current.filter((toast) => toast.id !== item.id))}>
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function Banner({ tone = "info", children }: { tone?: "info" | "error"; children: ReactNode }) {
  if (!children) return null;
  return <p className={tone === "error" ? "banner error" : "banner"}>{children}</p>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted">{children}</p>;
}

export function useToastedError(error: string | null) {
  const toast = useToast();
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!error) {
      seen.current = null;
      return;
    }
    if (seen.current === error) return;
    seen.current = error;
    toast(error, "error");
  }, [error, toast]);
}
