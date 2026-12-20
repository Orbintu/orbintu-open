"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UnauthenticatedError } from "@/lib/api";

/**
 * Loads a product view and keeps it fresh by polling while the tab is visible
 * (no realtime infrastructure): a Need moving Understanding → Working → Needs you
 * → Verifying → Complete shows up without a manual refresh.
 */
export function useProductView<T>(fetcher: () => Promise<T>, deps: readonly unknown[], intervalMs = 5000) {
  const router = useRouter();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<"NOT_FOUND" | "FAILED" | null>(null);
  const fetcherRef = useRef(fetcher);
  useEffect(() => { fetcherRef.current = fetcher; });

  const reload = useCallback(async () => {
    try { setData(await fetcherRef.current()); setError(null); }
    catch (e) {
      if (e instanceof UnauthenticatedError) { router.push("/login"); return; }
      setError(e instanceof Error && /404/.test(e.message) ? "NOT_FOUND" : "FAILED");
    }
  }, [router]);

  useEffect(() => {
    let alive = true;
    const tick = () => { if (alive && document.visibilityState === "visible") void reload(); };
    tick();
    const timer = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, intervalMs, ...deps]);

  return { data, error, reload };
}

const EXPERT_KEY = "orbintu.expertMode";
/** Product mode is the default; expert mode is an explicit, remembered opt-in. */
export function useExpertMode(): [boolean, (v: boolean) => void] {
  const [expert, setExpert] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => { try { setExpert(window.localStorage.getItem(EXPERT_KEY) === "1"); } catch { /* storage unavailable */ } });
    return () => cancelAnimationFrame(id);
  }, []);
  const set = (v: boolean) => { setExpert(v); try { window.localStorage.setItem(EXPERT_KEY, v ? "1" : "0"); } catch { /* storage unavailable */ } };
  return [expert, set];
}
