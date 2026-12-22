-- O mesmo comentário é único por ÁREA (a mesma conta pode estar conectada em áreas de trabalho diferentes).
DROP INDEX "comments_network_externalId_key";
CREATE UNIQUE INDEX "comments_workspaceId_network_externalId_key" ON "comments"("workspaceId", "network", "externalId");
