-- AlterTable
ALTER TABLE "ForexTradeDetail" ADD COLUMN     "closedVolume" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "disciplineScore" INTEGER,
ADD COLUMN     "entryScreenshotUrl" TEXT,
ADD COLUMN     "executionQuality" INTEGER,
ADD COLUMN     "exitScreenshotUrl" TEXT,
ADD COLUMN     "lessonsLearned" TEXT,
ADD COLUMN     "plannedRR" DECIMAL(10,4),
ADD COLUMN     "plannedRiskAmount" DECIMAL(18,2),
ADD COLUMN     "plannedRiskPct" DECIMAL(10,4),
ADD COLUMN     "realizedPips" DOUBLE PRECISION,
ADD COLUMN     "realizedPnl" DECIMAL(18,2),
ADD COLUMN     "reviewNotes" TEXT,
ADD COLUMN     "ruleViolations" TEXT[],
ADD COLUMN     "session" TEXT,
ADD COLUMN     "setupQuality" INTEGER,
ADD COLUMN     "setupType" TEXT,
ADD COLUMN     "slippagePips" DOUBLE PRECISION,
ADD COLUMN     "spreadPips" DOUBLE PRECISION,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'OPEN',
ADD COLUMN     "strategyId" TEXT,
ADD COLUMN     "tags" TEXT[];

-- CreateTable
CREATE TABLE "ForexCloseExecution" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "closingVolume" DECIMAL(12,2) NOT NULL,
    "exitPrice" DECIMAL(18,8) NOT NULL,
    "exitAt" TIMESTAMP(3) NOT NULL,
    "commission" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "swap" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "otherFees" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "realizedPnl" DECIMAL(18,2) NOT NULL,
    "realizedPips" DOUBLE PRECISION,
    "clientExecId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ForexCloseExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ForexStrategy" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "marketConditions" TEXT,
    "preferredInstruments" TEXT[],
    "preferredTimeframe" TEXT,
    "entryCriteria" TEXT,
    "exitCriteria" TEXT,
    "riskRules" TEXT,
    "tags" TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForexStrategy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradeAttachment" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'OTHER',
    "url" TEXT NOT NULL,
    "storagePath" TEXT,
    "originalName" TEXT,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "caption" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TradeAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ForexCloseExecution_tradeId_exitAt_idx" ON "ForexCloseExecution"("tradeId", "exitAt");

-- CreateIndex
CREATE INDEX "ForexCloseExecution_userId_idx" ON "ForexCloseExecution"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ForexCloseExecution_tradeId_clientExecId_key" ON "ForexCloseExecution"("tradeId", "clientExecId");

-- CreateIndex
CREATE INDEX "ForexStrategy_userId_isActive_idx" ON "ForexStrategy"("userId", "isActive");

-- CreateIndex
CREATE INDEX "TradeAttachment_tradeId_createdAt_idx" ON "TradeAttachment"("tradeId", "createdAt");

-- CreateIndex
CREATE INDEX "TradeAttachment_userId_idx" ON "TradeAttachment"("userId");

-- AddForeignKey
ALTER TABLE "ForexTradeDetail" ADD CONSTRAINT "ForexTradeDetail_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "ForexStrategy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexCloseExecution" ADD CONSTRAINT "ForexCloseExecution_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexCloseExecution" ADD CONSTRAINT "ForexCloseExecution_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexStrategy" ADD CONSTRAINT "ForexStrategy_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradeAttachment" ADD CONSTRAINT "TradeAttachment_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradeAttachment" ADD CONSTRAINT "TradeAttachment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

