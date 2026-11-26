-- Migration: remove legacy firebase_uid column (idempotent)
-- Safe to run multiple times; no-op if column already removed.
DO $$ 
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'firebase_uid'
  ) THEN
    ALTER TABLE "users" DROP COLUMN "firebase_uid";
  END IF;
END $$;