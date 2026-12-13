CREATE TABLE `admin_alert_comment` (
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updateCounter` integer,
	`id` text PRIMARY KEY,
	`alertId` text(255) NOT NULL,
	`userId` text NOT NULL,
	`body` text(4000) NOT NULL,
	`mentionedUserIds` text NOT NULL,
	`editedAt` integer,
	CONSTRAINT `fk_admin_alert_comment_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `admin_notification_preference` (
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updateCounter` integer,
	`id` text PRIMARY KEY,
	`userId` text NOT NULL,
	`emailErrorsEnabled` integer NOT NULL,
	`emailCommentsEnabled` integer,
	CONSTRAINT `fk_admin_notification_preference_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `admin_push_device_setting` (
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updateCounter` integer,
	`id` text PRIMARY KEY,
	`pushSubscriptionId` text NOT NULL,
	`userId` text NOT NULL,
	`severityLevel` text(20) NOT NULL,
	`internalEnabled` integer NOT NULL,
	`externalEnabled` integer NOT NULL,
	`disabledKinds` text NOT NULL,
	`commentsEnabled` integer,
	CONSTRAINT `fk_admin_push_device_setting_pushSubscriptionId_push_subscription_id_fk` FOREIGN KEY (`pushSubscriptionId`) REFERENCES `push_subscription`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_admin_push_device_setting_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `heartbeat_check` (
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updateCounter` integer,
	`id` text PRIMARY KEY,
	`name` text(64) NOT NULL,
	`intervalSeconds` integer NOT NULL,
	`graceSeconds` integer NOT NULL,
	`apiKeyId` text(255) NOT NULL,
	`lastPingAt` integer,
	`lastStatus` text(20),
	`lastExitCode` integer,
	`missedAt` integer,
	`failedAt` integer,
	`pausedAt` integer,
	`resumedAt` integer
);
--> statement-breakpoint
CREATE TABLE `push_subscription` (
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updateCounter` integer,
	`id` text PRIMARY KEY,
	`userId` text NOT NULL,
	`channel` text(20) NOT NULL,
	`endpoint` text(2048) NOT NULL,
	`p256dh` text(128) NOT NULL,
	`auth` text(64) NOT NULL,
	`deviceName` text(64) NOT NULL,
	`lastSuccessAt` integer,
	`lastFailureAt` integer,
	`consecutiveFailures` integer NOT NULL,
	CONSTRAINT `fk_push_subscription_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
ALTER TABLE `admin_alert` ADD `pushedAt` integer;--> statement-breakpoint
CREATE INDEX `admin_alert_comment_alert_id_created_at_idx` ON `admin_alert_comment` (`alertId`,`createdAt`);--> statement-breakpoint
CREATE UNIQUE INDEX `admin_notification_preference_user_id_unique` ON `admin_notification_preference` (`userId`);--> statement-breakpoint
CREATE UNIQUE INDEX `admin_push_device_setting_push_subscription_id_unique` ON `admin_push_device_setting` (`pushSubscriptionId`);--> statement-breakpoint
CREATE UNIQUE INDEX `heartbeat_check_name_unique` ON `heartbeat_check` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `push_subscription_endpoint_unique` ON `push_subscription` (`endpoint`);--> statement-breakpoint
CREATE INDEX `push_subscription_user_id_channel_idx` ON `push_subscription` (`userId`,`channel`);