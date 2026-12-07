-- AlterTable (additive, safe defaults for existing users — #17)
ALTER TABLE "users"
  ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "users_is_active_idx" ON "users"("is_active");
