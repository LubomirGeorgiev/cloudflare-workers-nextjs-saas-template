CREATE TABLE `admin_alert` (
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updateCounter` integer,
	`id` text PRIMARY KEY,
	`kind` text(100) NOT NULL,
	`severity` text(20) NOT NULL,
	`dedupeKey` text(600) NOT NULL,
	`subjectType` text(50) NOT NULL,
	`subjectId` text(255),
	`teamId` text(255),
	`count` integer NOT NULL,
	`firstSeenAt` integer NOT NULL,
	`lastSeenAt` integer NOT NULL,
	`readAt` integer,
	`readByUserId` text(255),
	`details` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_alert_dedupe_key_unique` ON `admin_alert` (`dedupeKey`);--> statement-breakpoint
CREATE INDEX `admin_alert_read_at_last_seen_at_idx` ON `admin_alert` (`readAt`,`lastSeenAt`);--> statement-breakpoint
CREATE INDEX `admin_alert_severity_read_at_last_seen_at_idx` ON `admin_alert` (`severity`,`readAt`,`lastSeenAt`);--> statement-breakpoint
CREATE INDEX `admin_alert_team_id_idx` ON `admin_alert` (`teamId`);