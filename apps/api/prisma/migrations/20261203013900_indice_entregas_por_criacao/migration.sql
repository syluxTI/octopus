-- Dashboard: contagem das entregas criadas no período, por situação.
CREATE INDEX "publication_targets_workspaceId_createdAt_idx" ON "publication_targets"("workspaceId", "createdAt");
