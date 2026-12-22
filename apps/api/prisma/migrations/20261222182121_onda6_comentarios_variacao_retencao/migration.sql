-- CreateEnum
CREATE TYPE "CommentStatus" AS ENUM ('NEW', 'SUGGESTED', 'SENDING', 'REPLIED', 'IGNORED', 'BLOCKED', 'FAILED');

-- AlterTable
ALTER TABLE "media_assets" ADD COLUMN     "purgedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "publication_targets" ADD COLUMN     "commentsAt" TIMESTAMPTZ(3),
ADD COLUMN     "nextCommentsAt" TIMESTAMPTZ(3),
ADD COLUMN     "staggerIndex" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "textBody" TEXT,
ADD COLUMN     "textTitle" TEXT;

-- AlterTable
ALTER TABLE "publications" ADD COLUMN     "staggerMinutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "varyTextPerProfile" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "comments" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "network" "Network" NOT NULL,
    "destination" "Destination" NOT NULL,
    "externalId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorExternalId" TEXT,
    "authorAvatarUrl" TEXT,
    "text" TEXT NOT NULL,
    "postedAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "CommentStatus" NOT NULL DEFAULT 'NEW',
    "suggestion" TEXT,
    "suggestionModel" TEXT,
    "suggestedAt" TIMESTAMPTZ(3),
    "blockedTerm" TEXT,
    "replyText" TEXT,
    "replyExternalId" TEXT,
    "repliedAt" TIMESTAMPTZ(3),
    "repliedById" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comment_settings" (
    "workspaceId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "autoSuggest" BOOLEAN NOT NULL DEFAULT true,
    "tone" TEXT NOT NULL DEFAULT '',
    "blocklist" TEXT[],
    "lastSyncAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comment_settings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateIndex
CREATE INDEX "comments_workspaceId_status_postedAt_idx" ON "comments"("workspaceId", "status", "postedAt");

-- CreateIndex
CREATE INDEX "comments_workspaceId_postedAt_idx" ON "comments"("workspaceId", "postedAt");

-- CreateIndex
CREATE INDEX "comments_targetId_idx" ON "comments"("targetId");

-- CreateIndex
CREATE INDEX "comments_profileId_idx" ON "comments"("profileId");

-- CreateIndex
CREATE UNIQUE INDEX "comments_network_externalId_key" ON "comments"("network", "externalId");

-- CreateIndex
CREATE INDEX "media_assets_purgedAt_createdAt_idx" ON "media_assets"("purgedAt", "createdAt");

-- CreateIndex
CREATE INDEX "publication_targets_nextCommentsAt_idx" ON "publication_targets"("nextCommentsAt");

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "publication_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_repliedById_fkey" FOREIGN KEY ("repliedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comment_settings" ADD CONSTRAINT "comment_settings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
