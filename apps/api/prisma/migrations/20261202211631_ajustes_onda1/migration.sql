-- Opções por perfil na entrega (ex.: privacidade por conta do TikTok)
ALTER TABLE "publication_targets" ADD COLUMN     "options" JSONB;

-- Contagem de falhas de login por conta na janela
CREATE INDEX "audit_logs_action_entityId_createdAt_idx" ON "audit_logs"("action", "entityId", "createdAt");

-- Nome de área único (fecha a corrida entre duas criações simultâneas)
CREATE UNIQUE INDEX "workspaces_name_key" ON "workspaces"("name");
