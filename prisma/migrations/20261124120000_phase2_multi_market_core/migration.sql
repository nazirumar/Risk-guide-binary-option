-- CreateEnum
CREATE TYPE "Market" AS ENUM ('BINARY_OPTIONS', 'FOREX');

-- CreateEnum
CREATE TYPE "ForexDirection" AS ENUM ('LONG', 'SHORT');

-- AlterTable
ALTER TABLE "TradingAccount" ADD COLUMN     "equity" DECIMAL(65,30),
ADD COLUMN     "equityUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "leverage" INTEGER,
ADD COLUMN     "marginCurrency" TEXT,
ADD COLUMN     "market" "Market";

-- AlterTable
ALTER TABLE "Trade" ADD COLUMN     "market" "Market" NOT NULL DEFAULT 'BINARY_OPTIONS';

-- AlterTable
ALTER TABLE "RiskProfile" ADD COLUMN     "forexMaxLeverage" INTEGER,
ADD COLUMN     "forexMaxOpenPositions" INTEGER,
ADD COLUMN     "forexMaxTotalOpenRiskPercent" DECIMAL(65,30),
ADD COLUMN     "forexMinMarginLevelPercent" DECIMAL(65,30),
ADD COLUMN     "forexRequireStopLoss" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "forexRiskPerPositionPercent" DECIMAL(65,30);

-- AlterTable
ALTER TABLE "Instrument" ADD COLUMN     "commissionPerLot" DOUBLE PRECISION,
ADD COLUMN     "contractSize" DOUBLE PRECISION,
ADD COLUMN     "digits" INTEGER,
ADD COLUMN     "swapLong" DOUBLE PRECISION,
ADD COLUMN     "swapShort" DOUBLE PRECISION,
ADD COLUMN     "volumeMax" DOUBLE PRECISION,
ADD COLUMN     "volumeMin" DOUBLE PRECISION,
ADD COLUMN     "volumeStep" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "ForexTradeDetail" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "direction" "ForexDirection" NOT NULL,
    "volumeLots" DECIMAL(12,2) NOT NULL,
    "entryPrice" DECIMAL(18,8) NOT NULL,
    "exitPrice" DECIMAL(18,8),
    "stopLoss" DECIMAL(18,8),
    "takeProfit" DECIMAL(18,8),
    "pipsMoved" DOUBLE PRECISION,
    "commission" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "swap" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "rMultiple" DOUBLE PRECISION,
    "riskAmount" DECIMAL(18,2),
    "instrumentId" TEXT,
    "closeReason" TEXT,
    "exitAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForexTradeDetail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ForexTradeDetail_tradeId_key" ON "ForexTradeDetail"("tradeId");

-- CreateIndex
CREATE INDEX "ForexTradeDetail_instrumentId_idx" ON "ForexTradeDetail"("instrumentId");

-- CreateIndex
CREATE INDEX "ForexTradeDetail_direction_idx" ON "ForexTradeDetail"("direction");

-- CreateIndex
CREATE INDEX "Trade_market_openedAt_idx" ON "Trade"("market", "openedAt");

-- AddForeignKey
ALTER TABLE "ForexTradeDetail" ADD CONSTRAINT "ForexTradeDetail_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexTradeDetail" ADD CONSTRAINT "ForexTradeDetail_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

