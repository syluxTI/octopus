-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'CLIENT');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'BLOCKED');

-- CreateEnum
CREATE TYPE "Network" AS ENUM ('FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE');

-- CreateEnum
CREATE TYPE "Destination" AS ENUM ('FACEBOOK_REELS', 'INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'YOUTUBE_VIDEO', 'YOUTUBE_SHORTS');

-- CreateEnum
CREATE TYPE "ProfileKind" AS ENUM ('FACEBOOK_PAGE', 'INSTAGRAM_ACCOUNT', 'TIKTOK_ACCOUNT', 'YOUTUBE_CHANNEL');

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'ERROR');

-- CreateEnum
CREATE TYPE "MediaStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'READY', 'REJECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "PublicationMode" AS ENUM ('NOW', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('SCHEDULED', 'PROCESSING', 'PUBLISHED', 'PARTIAL', 'FAILED', 'CANCELED');

-- CreateEnum
CREATE TYPE "TargetStatus" AS ENUM ('SCHEDULED', 'QUEUED', 'PUBLISHING', 'WAITING_LIMIT', 'PUBLISHED', 'FAILED', 'CANCELED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ErrorKind" AS ENUM ('TRANSIENT', 'RATE_LIMIT', 'AUTH', 'CONTENT', 'PERMISSION', 'UNKNOWN');

-- CreateTable
CREATE TABLE "workspaces" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'CLIENT',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "photo" BYTEA,
    "photoMime" TEXT,
    "photoUpdatedAt" TIMESTAMPTZ(3),
    "lastLoginAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "ip" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "workspaceId" UUID,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "entity" TEXT,
    "entityId" TEXT,
    "meta" JSONB,
    "ip" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blocks" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "blockId" UUID NOT NULL,
    "network" "Network" NOT NULL,
    "externalId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "username" TEXT,
    "avatarUrl" TEXT,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "scopes" TEXT[],
    "accessTokenEnc" TEXT NOT NULL,
    "refreshTokenEnc" TEXT,
    "accessTokenExpiresAt" TIMESTAMPTZ(3),
    "refreshTokenExpiresAt" TIMESTAMPTZ(3),
    "lastRefreshedAt" TIMESTAMPTZ(3),
    "lastCheckedAt" TIMESTAMPTZ(3),
    "meta" JSONB,
    "connectedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profiles" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "blockId" UUID,
    "socialAccountId" UUID,
    "kind" "ProfileKind" NOT NULL,
    "network" "Network" NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT,
    "avatarUrl" TEXT,
    "url" TEXT,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "tokenEnc" TEXT,
    "tokenExpiresAt" TIMESTAMPTZ(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "followerCount" INTEGER,
    "meta" JSONB,
    "removedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "uploadedById" UUID NOT NULL,
    "originalName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sha256" TEXT,
    "status" "MediaStatus" NOT NULL DEFAULT 'UPLOADING',
    "rejectionReason" TEXT,
    "durationMs" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "fps" DOUBLE PRECISION,
    "videoCodec" TEXT,
    "audioCodec" TEXT,
    "bitrateKbps" INTEGER,
    "container" TEXT,
    "thumbnailKey" TEXT,
    "uploadState" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publications" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "mediaAssetId" UUID NOT NULL,
    "batchId" UUID,
    "baseText" TEXT NOT NULL,
    "mode" "PublicationMode" NOT NULL,
    "scheduledAt" TIMESTAMPTZ(3),
    "status" "PublicationStatus" NOT NULL DEFAULT 'SCHEDULED',
    "targetsTotal" INTEGER NOT NULL DEFAULT 0,
    "targetsPublished" INTEGER NOT NULL DEFAULT 0,
    "targetsFailed" INTEGER NOT NULL DEFAULT 0,
    "firstPublishedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publication_texts" (
    "id" UUID NOT NULL,
    "publicationId" UUID NOT NULL,
    "destination" "Destination" NOT NULL,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "options" JSONB,
    "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "aiModel" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publication_texts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publication_targets" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "publicationId" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "destination" "Destination" NOT NULL,
    "network" "Network" NOT NULL,
    "status" "TargetStatus" NOT NULL DEFAULT 'SCHEDULED',
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "errorKind" "ErrorKind",
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "skippedReason" TEXT,
    "queuedAt" TIMESTAMPTZ(3),
    "startedAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "externalId" TEXT,
    "permalink" TEXT,
    "platformState" JSONB,
    "views" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "metricsAt" TIMESTAMPTZ(3),
    "nextMetricsAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publication_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "target_metrics_daily" (
    "targetId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "workspaceId" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "destination" "Destination" NOT NULL,
    "views" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "viewsDelta" INTEGER NOT NULL DEFAULT 0,
    "likesDelta" INTEGER NOT NULL DEFAULT 0,
    "commentsDelta" INTEGER NOT NULL DEFAULT 0,
    "sharesDelta" INTEGER NOT NULL DEFAULT 0,
    "savesDelta" INTEGER NOT NULL DEFAULT 0,
    "collectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "target_metrics_daily_pkey" PRIMARY KEY ("targetId","date")
);

-- CreateTable
CREATE TABLE "profile_metrics_daily" (
    "profileId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "workspaceId" UUID NOT NULL,
    "followers" INTEGER,
    "followersDelta" INTEGER NOT NULL DEFAULT 0,
    "collectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_metrics_daily_pkey" PRIMARY KEY ("profileId","date")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_workspaceId_idx" ON "users"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tokenHash_key" ON "sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");

-- CreateIndex
CREATE INDEX "sessions_expiresAt_idx" ON "sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "audit_logs_workspaceId_createdAt_idx" ON "audit_logs"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_action_createdAt_idx" ON "audit_logs"("action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "blocks_workspaceId_name_key" ON "blocks"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "social_accounts_status_accessTokenExpiresAt_idx" ON "social_accounts"("status", "accessTokenExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_blockId_network_key" ON "social_accounts"("blockId", "network");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_workspaceId_network_externalId_key" ON "social_accounts"("workspaceId", "network", "externalId");

-- CreateIndex
CREATE INDEX "profiles_blockId_idx" ON "profiles"("blockId");

-- CreateIndex
CREATE INDEX "profiles_socialAccountId_idx" ON "profiles"("socialAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "profiles_workspaceId_kind_externalId_key" ON "profiles"("workspaceId", "kind", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_storageKey_key" ON "media_assets"("storageKey");

-- CreateIndex
CREATE INDEX "media_assets_workspaceId_createdAt_idx" ON "media_assets"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "publications_workspaceId_createdAt_idx" ON "publications"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "publications_workspaceId_status_idx" ON "publications"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "publications_batchId_idx" ON "publications"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "publication_texts_publicationId_destination_key" ON "publication_texts"("publicationId", "destination");

-- CreateIndex
CREATE INDEX "publication_targets_status_dueAt_idx" ON "publication_targets"("status", "dueAt");

-- CreateIndex
CREATE INDEX "publication_targets_profileId_destination_publishedAt_idx" ON "publication_targets"("profileId", "destination", "publishedAt");

-- CreateIndex
CREATE INDEX "publication_targets_workspaceId_publishedAt_idx" ON "publication_targets"("workspaceId", "publishedAt");

-- CreateIndex
CREATE INDEX "publication_targets_nextMetricsAt_idx" ON "publication_targets"("nextMetricsAt");

-- CreateIndex
CREATE UNIQUE INDEX "publication_targets_publicationId_profileId_destination_key" ON "publication_targets"("publicationId", "profileId", "destination");

-- CreateIndex
CREATE INDEX "target_metrics_daily_workspaceId_date_idx" ON "target_metrics_daily"("workspaceId", "date");

-- CreateIndex
CREATE INDEX "target_metrics_daily_profileId_date_idx" ON "target_metrics_daily"("profileId", "date");

-- CreateIndex
CREATE INDEX "profile_metrics_daily_workspaceId_date_idx" ON "profile_metrics_daily"("workspaceId", "date");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_blockId_fkey" FOREIGN KEY ("blockId") REFERENCES "blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_connectedById_fkey" FOREIGN KEY ("connectedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_blockId_fkey" FOREIGN KEY ("blockId") REFERENCES "blocks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publication_texts" ADD CONSTRAINT "publication_texts_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "publications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publication_targets" ADD CONSTRAINT "publication_targets_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "publications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publication_targets" ADD CONSTRAINT "publication_targets_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "target_metrics_daily" ADD CONSTRAINT "target_metrics_daily_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "publication_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_metrics_daily" ADD CONSTRAINT "profile_metrics_daily_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
