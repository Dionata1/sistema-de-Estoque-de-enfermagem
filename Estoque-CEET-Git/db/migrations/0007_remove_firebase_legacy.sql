-- Migration: remove legacy firebase columns
-- Generated: 2026-10-06 12:17:32
DO $$ 
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'firebase_uid'
  ) THEN
    ALTER TABLE "users" DROP COLUMN IF EXISTS "firebase_uid";
  END IF;
END $$;
