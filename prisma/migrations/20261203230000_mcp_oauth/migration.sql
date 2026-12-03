-- CreateTable
CREATE TABLE "McpClienteOauth" (
    "id" SERIAL NOT NULL,
    "clientId" TEXT NOT NULL,
    "secretoHash" TEXT,
    "nombre" TEXT NOT NULL,
    "redirectUris" TEXT[],
    "metodoAutenticacion" TEXT NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpClienteOauth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpCodigoOauth" (
    "id" SERIAL NOT NULL,
    "codigoHash" TEXT NOT NULL,
    "clienteId" INTEGER NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "desafioPkce" TEXT NOT NULL,
    "recurso" TEXT NOT NULL,
    "alcance" TEXT NOT NULL,
    "venceEn" TIMESTAMP(3) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpCodigoOauth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpTokenOauth" (
    "id" SERIAL NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "clienteId" INTEGER NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "familia" TEXT NOT NULL,
    "recurso" TEXT NOT NULL,
    "alcance" TEXT NOT NULL,
    "concedidoEn" TIMESTAMP(3) NOT NULL,
    "venceEn" TIMESTAMP(3) NOT NULL,
    "revocadoEn" TIMESTAMP(3),
    "usadoEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpTokenOauth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpLlamada" (
    "id" SERIAL NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "clienteId" INTEGER,
    "herramienta" TEXT NOT NULL,
    "argumentos" JSONB,
    "ok" BOOLEAN NOT NULL,
    "error" TEXT,
    "duracionMs" INTEGER,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpLlamada_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "McpClienteOauth_clientId_key" ON "McpClienteOauth"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "McpCodigoOauth_codigoHash_key" ON "McpCodigoOauth"("codigoHash");

-- CreateIndex
CREATE INDEX "McpCodigoOauth_usuarioId_idx" ON "McpCodigoOauth"("usuarioId");

-- CreateIndex
CREATE UNIQUE INDEX "McpTokenOauth_tokenHash_key" ON "McpTokenOauth"("tokenHash");

-- CreateIndex
CREATE INDEX "McpTokenOauth_usuarioId_idx" ON "McpTokenOauth"("usuarioId");

-- CreateIndex
CREATE INDEX "McpTokenOauth_familia_idx" ON "McpTokenOauth"("familia");

-- CreateIndex
CREATE INDEX "McpLlamada_usuarioId_creadoEn_idx" ON "McpLlamada"("usuarioId", "creadoEn");

-- CreateIndex
CREATE INDEX "McpLlamada_herramienta_creadoEn_idx" ON "McpLlamada"("herramienta", "creadoEn");

-- AddForeignKey
ALTER TABLE "McpCodigoOauth" ADD CONSTRAINT "McpCodigoOauth_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "McpClienteOauth"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpTokenOauth" ADD CONSTRAINT "McpTokenOauth_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "McpClienteOauth"("id") ON DELETE CASCADE ON UPDATE CASCADE;
