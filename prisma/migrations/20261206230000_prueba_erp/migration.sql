-- SESIÓN DE PRUEBA DEL MCP (2026-12-06): primera tanda de revertir_prueba_erp.
--
-- ADITIVA: dos tablas y dos enums nuevos, nada existente cambia. Va ANTES de
-- levantar la imagen (anotada en docs/deploy/MIGRACIONES-SIN-APLICAR.md): el
-- código nuevo busca la prueba abierta del usuario en cada escritura del MCP,
-- y sin estas tablas esa consulta falla.

-- CreateEnum
CREATE TYPE "EstadoPruebaErp" AS ENUM ('ABIERTA', 'CERRADA');

-- CreateEnum
CREATE TYPE "EstadoRegistroPruebaErp" AS ENUM ('EN_CURSO', 'ANOTADO');

-- CreateTable
CREATE TABLE "PruebaErp" (
    "id" SERIAL NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "clienteId" INTEGER,
    "localId" INTEGER,
    "motivo" TEXT NOT NULL,
    "estado" "EstadoPruebaErp" NOT NULL DEFAULT 'ABIERTA',
    "iniciadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cerradaEn" TIMESTAMP(3),

    CONSTRAINT "PruebaErp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PruebaErpRegistro" (
    "id" SERIAL NOT NULL,
    "pruebaId" INTEGER NOT NULL,
    "herramienta" TEXT NOT NULL,
    "mcpLlamadaId" INTEGER,
    "estado" "EstadoRegistroPruebaErp" NOT NULL DEFAULT 'EN_CURSO',
    "ok" BOOLEAN,
    "bitacoraIds" INTEGER[],
    "libro" JSONB,
    "filas" JSONB,
    "transacciones" TEXT[],
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PruebaErpRegistro_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PruebaErp_usuarioId_estado_idx" ON "PruebaErp"("usuarioId", "estado");

-- CreateIndex
CREATE INDEX "PruebaErpRegistro_pruebaId_id_idx" ON "PruebaErpRegistro"("pruebaId", "id");

-- AddForeignKey
ALTER TABLE "PruebaErpRegistro" ADD CONSTRAINT "PruebaErpRegistro_pruebaId_fkey" FOREIGN KEY ("pruebaId") REFERENCES "PruebaErp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- UNA SOLA PRUEBA ABIERTA POR USUARIO. Escrito a mano: Prisma no expresa un
-- índice parcial. Dos `iniciar_prueba_erp` a la vez del mismo usuario: uno
-- entra y el otro choca acá (P2002), no los dos.
CREATE UNIQUE INDEX "PruebaErp_una_abierta_por_usuario" ON "PruebaErp"("usuarioId") WHERE "estado" = 'ABIERTA';
