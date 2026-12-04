-- El pedido al depósito armado desde el chat (herramienta MCP
-- `armar_pedido_deposito`). Aditiva: dos tablas nuevas que nacen vacías. No
-- toca ninguna fila ni columna existente.
--
-- · PosTransferenciaPorAceptar: lo que el chat suma a un pedido YA ENVIADO,
--   esperando que el local lo acepte con "Agregar al pedido" de la pantalla.
--   El depósito no la lee.
-- · PedidoRenglonDelChat: cada renglón cargado, para que un reintento de la
--   misma lista no vuelva a sumar.

-- CreateTable
CREATE TABLE "PosTransferenciaPorAceptar" (
    "id" SERIAL NOT NULL,
    "posTransferenciaId" INTEGER NOT NULL,
    "productoId" INTEGER NOT NULL,
    "agregar" DECIMAL(12,2) NOT NULL,
    "unidad" "ModoPedido" NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosTransferenciaPorAceptar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PedidoRenglonDelChat" (
    "id" SERIAL NOT NULL,
    "localId" INTEGER NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "posTransferenciaId" INTEGER NOT NULL,
    "huella" TEXT NOT NULL,
    "resultado" JSONB NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PedidoRenglonDelChat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosTransferenciaPorAceptar_posTransferenciaId_productoId_key" ON "PosTransferenciaPorAceptar"("posTransferenciaId", "productoId");

-- CreateIndex
CREATE INDEX "PedidoRenglonDelChat_localId_huella_creadoEn_idx" ON "PedidoRenglonDelChat"("localId", "huella", "creadoEn");

-- AddForeignKey
ALTER TABLE "PosTransferenciaPorAceptar" ADD CONSTRAINT "PosTransferenciaPorAceptar_posTransferenciaId_fkey" FOREIGN KEY ("posTransferenciaId") REFERENCES "PosTransferencia"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosTransferenciaPorAceptar" ADD CONSTRAINT "PosTransferenciaPorAceptar_productoId_fkey" FOREIGN KEY ("productoId") REFERENCES "ProductoLocal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
