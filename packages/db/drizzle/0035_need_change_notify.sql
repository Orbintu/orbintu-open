-- BACKEND-03: committed canonical state -> realtime semantic projections.
--
-- A DB-level trigger, not an application-level call, is the one truthful way
-- to say "committed canonical state": Postgres only actually delivers a
-- NOTIFY sent inside a transaction once that transaction *commits* (never on
-- rollback), and a trigger fires for every write to `needs` regardless of
-- which of the ~20 `@orbintu/runtime` call sites performed it -- there is
-- exactly one write path today (`NeedRepository.create` / `.updateWithVersion`,
-- see `packages/db/src/repositories/need-repository.ts`), but a trigger
-- means a future write path can't silently go stale on this guarantee the
-- way an app-level "remember to call notify" convention could.
--
-- Payload is deliberately minimal (`workspace_id:id`) -- never `status` or
-- any other Need field. `apps/api`'s listener treats the payload only as a
-- cue to re-run the real, tenant-scoped `buildNeedView` projection; it never
-- trusts the notify payload as data. This keeps the "no internal/private
-- field leaks into the experience surface" guarantee from
-- `@orbintu/experience-contracts` intact, and sidesteps Postgres's 8000-byte
-- NOTIFY payload limit entirely.
CREATE OR REPLACE FUNCTION notify_need_changed() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('need_changed', NEW.workspace_id::text || ':' || NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER needs_notify_change
AFTER INSERT OR UPDATE ON needs
FOR EACH ROW
EXECUTE FUNCTION notify_need_changed();
