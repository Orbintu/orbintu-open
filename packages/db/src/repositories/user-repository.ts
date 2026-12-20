import { eq } from "drizzle-orm";
import type { Db } from "../client.js";
import { users } from "../schema/index.js";
import { NotFoundError } from "../errors.js";
import type { CreateUserInput, UserRepository } from "./types.js";

export function createUserRepository(db: Db): UserRepository {
  return {
    async create(input: CreateUserInput) {
      const inserted = await db.insert(users).values({ email: input.email, passwordHash: input.passwordHash ?? null }).returning();
      return inserted[0]!;
    },

    async getById(id) {
      const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async getByEmail(email) {
      const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
      return rows[0] ?? null;
    },

    async delete(id: string) {
      const deleted = await db.delete(users).where(eq(users.id, id)).returning();
      if (!deleted[0]) throw new NotFoundError("User", id);
    },
  };
}
