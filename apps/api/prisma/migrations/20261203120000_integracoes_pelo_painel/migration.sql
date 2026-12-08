-- Chaves dos aplicativos das redes e da IA gravadas pelo Admin (Configurações → Integrações).
-- CreateTable
CREATE TABLE "integration_settings" (
    "key" TEXT NOT NULL,
    "clientId" TEXT,
    "secretEnc" TEXT,
    "options" JSONB,
    "updatedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_settings_pkey" PRIMARY KEY ("key")
);

-- AddForeignKey
ALTER TABLE "integration_settings" ADD CONSTRAINT "integration_settings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
