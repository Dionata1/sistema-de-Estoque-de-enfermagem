CREATE TABLE "backup_restore_chunks" (
	"session_id" text NOT NULL,
	"file_id" bigint NOT NULL,
	"chunk_index" integer NOT NULL,
	"content" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_restore_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"payload" jsonb NOT NULL,
	"expires_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"notification_key" text NOT NULL,
	"user_id" bigint NOT NULL,
	"subject" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" text NOT NULL,
	CONSTRAINT "notification_deliveries_notification_key_unique" UNIQUE("notification_key")
);
--> statement-breakpoint
CREATE TABLE "operation_records" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'Ativo' NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
DROP INDEX "batches_product_batch_uidx";--> statement-breakpoint
ALTER TABLE "batches" ADD COLUMN "location_id" bigint;--> statement-breakpoint
ALTER TABLE "batches" ADD COLUMN "unit_cost" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "acknowledgement" jsonb;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "return_events" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "simulation_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "backup_restore_chunks" ADD CONSTRAINT "backup_restore_chunks_session_id_backup_restore_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."backup_restore_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_restore_sessions" ADD CONSTRAINT "backup_restore_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_records" ADD CONSTRAINT "operation_records_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backup_restore_chunk_unique" ON "backup_restore_chunks" USING btree ("session_id","file_id","chunk_index");--> statement-breakpoint
CREATE INDEX "operation_records_kind_status_idx" ON "operation_records" USING btree ("kind","status");--> statement-breakpoint
ALTER TABLE "batches" ADD CONSTRAINT "batches_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "batches_product_batch_location_uidx" ON "batches" USING btree ("product_id",lower(btrim("batch_number")),COALESCE("location_id", 0));
--> statement-breakpoint
INSERT INTO settings(id,institution_name,logo,theme,expiration_alert_days,backup_retention_days,fifo_mode) VALUES(1,'CEET Giuseppe Altoé','','light',30,30,false) ON CONFLICT(id) DO NOTHING;

--> statement-breakpoint
UPDATE batches b SET location_id=p.location_id FROM products p WHERE b.product_id=p.id AND b.location_id IS NULL AND p.location_id IS NOT NULL;
