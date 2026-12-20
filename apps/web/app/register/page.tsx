"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { register } from "@/lib/api";

/**
 * UI-11 — Auth carries the real ORBINTU identity, quiet and centered
 * — never a marketing page, never a generic unstyled Tailwind form.
 */
export default function RegisterPage() {
  const router = useRouter();
  const passwordHintId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await register(email, password);
      router.push("/");
    } catch {
      setError("Could not register — that email may already be in use, or the password is too short (8 characters minimum).");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-svh w-full items-center justify-center px-6 py-10">
      <div className="flex w-full max-w-sm flex-col gap-8">
        <div className="text-center">
          <p className="text-sm font-bold tracking-tight">ORBINTU</p>
          <h1 className="text-display mt-3">Create your workspace</h1>
        </div>
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Email
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded-md border px-3 py-2 text-sm"
              style={{ borderColor: "var(--border-subtle)", background: "var(--surface-2)" }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Password
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              aria-describedby={passwordHintId}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-md border px-3 py-2 text-sm"
              style={{ borderColor: "var(--border-subtle)", background: "var(--surface-2)" }}
            />
          </label>
          <p id={passwordHintId} className="text-metadata">
            At least 8 characters.
          </p>
          {error ? (
            <p role="alert" className="text-sm" style={{ color: "var(--danger-foreground)" }}>
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={submitting} className="btn-primary mt-2 justify-center py-2">
            Create account
          </button>
        </form>
        <p className="text-center text-sm" style={{ color: "var(--muted-foreground)" }}>
          Already have an account?{" "}
          <Link href="/login" className="underline" style={{ color: "var(--foreground)" }}>
            Log in
          </Link>
        </p>
      </div>
    </main>
  );
}
