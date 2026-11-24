-- CreateTable
CREATE TABLE "ForexRiskProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "maxRiskPerTradePercent" DECIMAL(65,30),
    "maxFixedCashRisk" DECIMAL(18,2),
    "maxLots" DECIMAL(12,2),
    "minStopLossPips" DECIMAL(10,2),
    "requireStopLoss" BOOLEAN NOT NULL DEFAULT true,
    "maxDailyLossPercent" DECIMAL(65,30),
    "maxDailyLossAmount" DECIMAL(18,2),
    "maxTradesPerDay" INTEGER,
    "maxConsecutiveLosses" INTEGER,
    "dailyProfitLockPercent" DECIMAL(65,30),
    "dailyLossBasis" TEXT NOT NULL DEFAULT 'REALIZED_PLUS_UNREALIZED',
    "maxTotalOpenRiskPercent" DECIMAL(65,30),
    "maxTotalOpenRiskAmount" DECIMAL(18,2),
    "maxOpenPositions" INTEGER,
    "maxAggregateExposure" DECIMAL(18,2),
    "maxMarginUtilizationPercent" DECIMAL(65,30),
    "minFreeMargin" DECIMAL(18,2),
    "maxDailyDrawdownPercent" DECIMAL(65,30),
    "maxWeeklyDrawdownPercent" DECIMAL(65,30),
    "maxMonthlyDrawdownPercent" DECIMAL(65,30),
    "maxDrawdownPercent" DECIMAL(65,30),
    "drawdownBasis" TEXT NOT NULL DEFAULT 'EQUITY',
    "missingStopLossPolicy" TEXT NOT NULL DEFAULT 'FULL_PER_TRADE_BUDGET',
    "cooldownMinutes" INTEGER,
    "lockoutMinutes" INTEGER,
    "lossStreakRiskReductionPercent" DECIMAL(65,30),
    "maxNetCurrencyExposurePercent" DECIMAL(65,30),
    "correlationThreshold" DECIMAL(65,30),
    "ruleOverrides" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForexRiskProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ForexRiskEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "market" TEXT NOT NULL DEFAULT 'FOREX',
    "category" TEXT NOT NULL,
    "ruleCode" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reasonCodes" TEXT[],
    "details" JSONB NOT NULL,
    "configVersion" INTEGER,
    "proposedTradeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ForexRiskEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountEquitySnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "equity" DECIMAL(18,2) NOT NULL,
    "balance" DECIMAL(18,2) NOT NULL,
    "source" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountEquitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ForexRiskProfile_tradingAccountId_key" ON "ForexRiskProfile"("tradingAccountId");

-- CreateIndex
CREATE INDEX "ForexRiskProfile_userId_idx" ON "ForexRiskProfile"("userId");

-- CreateIndex
CREATE INDEX "ForexRiskEvent_userId_createdAt_idx" ON "ForexRiskEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ForexRiskEvent_tradingAccountId_createdAt_idx" ON "ForexRiskEvent"("tradingAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "ForexRiskEvent_tradingAccountId_ruleCode_createdAt_idx" ON "ForexRiskEvent"("tradingAccountId", "ruleCode", "createdAt");

-- CreateIndex
CREATE INDEX "AccountEquitySnapshot_tradingAccountId_recordedAt_idx" ON "AccountEquitySnapshot"("tradingAccountId", "recordedAt");

-- CreateIndex
CREATE INDEX "AccountEquitySnapshot_userId_recordedAt_idx" ON "AccountEquitySnapshot"("userId", "recordedAt");

-- AddForeignKey
ALTER TABLE "ForexRiskProfile" ADD CONSTRAINT "ForexRiskProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexRiskProfile" ADD CONSTRAINT "ForexRiskProfile_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexRiskEvent" ADD CONSTRAINT "ForexRiskEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexRiskEvent" ADD CONSTRAINT "ForexRiskEvent_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountEquitySnapshot" ADD CONSTRAINT "AccountEquitySnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountEquitySnapshot" ADD CONSTRAINT "AccountEquitySnapshot_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

