-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('DEMO', 'REAL');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('DEPOSIT', 'WITHDRAWAL', 'BONUS', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "TradeDirection" AS ENUM ('CALL', 'PUT');

-- CreateEnum
CREATE TYPE "TradeResult" AS ENUM ('WIN', 'LOSS', 'TIE', 'OPEN');

-- CreateEnum
CREATE TYPE "Market" AS ENUM ('BINARY_OPTIONS', 'FOREX');

-- CreateEnum
CREATE TYPE "ForexDirection" AS ENUM ('LONG', 'SHORT');

-- CreateEnum
CREATE TYPE "TradeEmotion" AS ENUM ('CALM', 'CONFIDENT', 'FEARFUL', 'GREEDY', 'REVENGE', 'TIRED', 'BORED');

-- CreateEnum
CREATE TYPE "StakingMethod" AS ENUM ('FIXED_AMOUNT', 'FIXED_PERCENT', 'COMPOUNDING', 'ANTI_MARTINGALE', 'FIBONACCI', 'MARTINGALE', 'KELLY_FRACTION', 'CUSTOM');

-- CreateEnum
CREATE TYPE "GoalType" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'BALANCE_TARGET');

-- CreateEnum
CREATE TYPE "GoalStatus" AS ENUM ('ACTIVE', 'ACHIEVED', 'MISSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LockoutReason" AS ENUM ('DAILY_LOSS', 'CONSEC_LOSSES', 'MAX_TRADES', 'WEEKLY_LOSS', 'MANUAL');

-- CreateEnum
CREATE TYPE "TradingSessionMood" AS ENUM ('FOCUSED', 'CALM', 'TIRED', 'FRUSTRATED', 'CONFIDENT', 'REVENGEFUL');

-- CreateEnum
CREATE TYPE "PreTradeReasonMode" AS ENUM ('OFF', 'OPTIONAL', 'REQUIRED');

-- CreateEnum
CREATE TYPE "BalanceCheckResolution" AS ENUM ('MATCHED', 'ADJUSTED', 'IGNORED');

-- CreateEnum
CREATE TYPE "BalanceSyncReminderFrequency" AS ENUM ('DAILY', 'WEEKLY', 'OFF');

-- CreateEnum
CREATE TYPE "WithdrawalRuleType" AS ENUM ('PERCENT_OF_PROFIT', 'FIXED_AMOUNT', 'BALANCE_ABOVE_THRESHOLD');

-- CreateEnum
CREATE TYPE "WithdrawalFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "WithdrawalBaseline" AS ENUM ('STARTING_BALANCE', 'LAST_WITHDRAWAL', 'HIGH_WATER_MARK');

-- CreateEnum
CREATE TYPE "SubscriptionPlan" AS ENUM ('FREE', 'PRO');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PaymentProvider" AS ENUM ('PAYSTACK', 'STRIPE');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "emailVerified" TIMESTAMP(3),
    "passwordHash" TEXT,
    "image" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "baseCurrency" TEXT NOT NULL DEFAULT 'USD',
    "isOnboarded" BOOLEAN NOT NULL DEFAULT false,
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "checklistItems" JSONB,
    "dailyJournal" JSONB,
    "notificationPrefs" JSONB,
    "tradingHours" JSONB,
    "tiltScore" DECIMAL(65,30),
    "lastTiltAt" TIMESTAMP(3),
    "preTradeConfirmSkipDemo" BOOLEAN NOT NULL DEFAULT false,
    "preTradeCooldownSeconds" INTEGER NOT NULL DEFAULT 5,
    "preTradeRequirePlanCheckbox" BOOLEAN NOT NULL DEFAULT false,
    "preTradeReasonMode" "PreTradeReasonMode" NOT NULL DEFAULT 'OPTIONAL',
    "marketWarningsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "marketWarningsIgnoreAvoidDemo" BOOLEAN NOT NULL DEFAULT false,
    "avoidOverrideWeight" INTEGER NOT NULL DEFAULT 5,
    "balanceSyncTolerancePercent" DECIMAL(65,30) NOT NULL DEFAULT 0.5,
    "balanceSyncReminderFrequency" "BalanceSyncReminderFrequency" NOT NULL DEFAULT 'DAILY',
    "balanceSyncLastPromptedAt" TIMESTAMP(3),
    "bigWinDayPercent" DECIMAL(65,30),
    "bigWinDayLastPromptedAt" TIMESTAMP(3),
    "disciplineScore" DECIMAL(65,30),
    "disciplineScoreUpdatedAt" TIMESTAMP(3),
    "newsWarningEnabled" BOOLEAN NOT NULL DEFAULT true,
    "newsWarningMinutes" INTEGER NOT NULL DEFAULT 15,
    "telegramAlertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "telegramAlertsPaused" BOOLEAN NOT NULL DEFAULT false,
    "telegramDailySummaryTime" TEXT,
    "telegramLinkCode" TEXT,
    "telegramLinkCodeExpiresAt" TIMESTAMP(3),
    "aiReviewEnabled" BOOLEAN NOT NULL DEFAULT false,
    "aiCoachEnabled" BOOLEAN NOT NULL DEFAULT false,
    "coachIncludeNotes" BOOLEAN NOT NULL DEFAULT false,
    "coachMessagesToday" INTEGER NOT NULL DEFAULT 0,
    "coachLastMessageAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Authenticator" (
    "credentialID" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "credentialPublicKey" TEXT NOT NULL,
    "counter" INTEGER NOT NULL,
    "credentialDeviceType" TEXT NOT NULL,
    "credentialBackedUp" BOOLEAN NOT NULL,
    "transports" TEXT,

    CONSTRAINT "Authenticator_pkey" PRIMARY KEY ("credentialID")
);

-- CreateTable
CREATE TABLE "AuthSession" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "PasswordReset" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordReset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradingAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "broker" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "type" "AccountType" NOT NULL DEFAULT 'DEMO',
    "startingBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "currentBalance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "highWaterMark" DECIMAL(65,30),
    "market" "Market",
    "leverage" INTEGER,
    "marginCurrency" TEXT,
    "equity" DECIMAL(65,30),
    "equityUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "type" "TransactionType" NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "note" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT,
    "externalId" TEXT,
    "importBatchId" TEXT,

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Strategy" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT NOT NULL DEFAULT '#64748b',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "totalTrades" INTEGER NOT NULL DEFAULT 0,
    "winRate" DECIMAL(65,30),
    "expectancyPerTrade" DECIMAL(65,30),
    "profitFactor" DECIMAL(65,30),
    "isValidated" BOOLEAN NOT NULL DEFAULT false,
    "lastValidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Strategy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Trade" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "strategyId" TEXT,
    "market" "Market" NOT NULL DEFAULT 'BINARY_OPTIONS',
    "asset" TEXT NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "stake" DECIMAL(65,30) NOT NULL,
    "payoutPercent" DECIMAL(65,30) NOT NULL,
    "expiryMinutes" INTEGER NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "result" "TradeResult" NOT NULL DEFAULT 'OPEN',
    "profitLoss" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "balanceAfter" DECIMAL(65,30),
    "timeframe" TEXT,
    "setupNotes" TEXT,
    "emotion" "TradeEmotion",
    "followedPlan" BOOLEAN NOT NULL DEFAULT true,
    "screenshotUrl" TEXT,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "marketRating" TEXT,
    "marketScore" INTEGER,
    "volatilityPercentile" DOUBLE PRECISION,
    "marketSession" TEXT,
    "marketDataMissing" BOOLEAN NOT NULL DEFAULT false,
    "ignoredAvoidWarning" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT,
    "externalId" TEXT,
    "importBatchId" TEXT,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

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
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "realizedPnl" DECIMAL(18,2),
    "realizedPips" DOUBLE PRECISION,
    "closedVolume" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "setupType" TEXT,
    "tags" TEXT[],
    "plannedRiskAmount" DECIMAL(18,2),
    "plannedRiskPct" DECIMAL(10,4),
    "plannedRR" DECIMAL(10,4),
    "session" TEXT,
    "spreadPips" DOUBLE PRECISION,
    "slippagePips" DOUBLE PRECISION,
    "entryScreenshotUrl" TEXT,
    "exitScreenshotUrl" TEXT,
    "setupQuality" INTEGER,
    "executionQuality" INTEGER,
    "disciplineScore" INTEGER,
    "ruleViolations" TEXT[],
    "lessonsLearned" TEXT,
    "reviewNotes" TEXT,
    "strategyId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForexTradeDetail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiskProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT,
    "riskPerTradePercent" DECIMAL(65,30) NOT NULL DEFAULT 2,
    "maxDailyLossPercent" DECIMAL(65,30) NOT NULL DEFAULT 6,
    "maxDailyLossAmount" DECIMAL(65,30),
    "dailyProfitTargetPercent" DECIMAL(65,30),
    "maxTradesPerDay" INTEGER NOT NULL DEFAULT 10,
    "maxConsecutiveLosses" INTEGER NOT NULL DEFAULT 3,
    "cooldownMinutes" INTEGER NOT NULL DEFAULT 15,
    "maxOpenTrades" INTEGER NOT NULL DEFAULT 3,
    "weeklyLossLimitPercent" DECIMAL(65,30),
    "tiltDetectionEnabled" BOOLEAN NOT NULL DEFAULT true,
    "tiltThreshold" DECIMAL(65,30),
    "rapidRetradeMinutes" INTEGER,
    "stakeEscalationFactor" DECIMAL(65,30),
    "maxTradesPerHour" INTEGER,
    "lockoutEnabled" BOOLEAN NOT NULL DEFAULT true,
    "forexRiskPerPositionPercent" DECIMAL(65,30),
    "forexMaxTotalOpenRiskPercent" DECIMAL(65,30),
    "forexMinMarginLevelPercent" DECIMAL(65,30),
    "forexMaxLeverage" INTEGER,
    "forexRequireStopLoss" BOOLEAN NOT NULL DEFAULT true,
    "forexMaxOpenPositions" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RiskProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StakingPlan" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "method" "StakingMethod" NOT NULL,
    "config" JSONB NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StakingPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradingSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "startBalance" DECIMAL(65,30) NOT NULL,
    "endBalance" DECIMAL(65,30),
    "notes" TEXT,
    "mood" "TradingSessionMood",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Goal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "GoalType" NOT NULL,
    "targetAmount" DECIMAL(65,30) NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "GoalStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Goal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lockout" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" "LockoutReason" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "overriddenAt" TIMESTAMP(3),
    "overrideReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lockout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TiltEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradeId" TEXT,
    "score" DECIMAL(65,30) NOT NULL,
    "level" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TiltEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CancelledTradeAttempt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stake" DECIMAL(65,30) NOT NULL,
    "asset" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CancelledTradeAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BalanceCheck" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "appBalance" DECIMAL(65,30) NOT NULL,
    "brokerBalance" DECIMAL(65,30) NOT NULL,
    "difference" DECIMAL(65,30) NOT NULL,
    "resolution" "BalanceCheckResolution",
    "note" TEXT,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BalanceCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WithdrawalRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tradingAccountId" TEXT NOT NULL,
    "type" "WithdrawalRuleType" NOT NULL,
    "value" DECIMAL(65,30) NOT NULL,
    "frequency" "WithdrawalFrequency" NOT NULL,
    "baseline" "WithdrawalBaseline" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastTriggeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WithdrawalRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyScore" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "score" DECIMAL(65,30) NOT NULL,
    "breakdown" JSONB NOT NULL,
    "isRestDay" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsEvent" (
    "id" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "forecast" TEXT,
    "actual" TEXT,
    "url" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NewsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsArticle" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "currency" TEXT[],
    "symbols" TEXT[],
    "impact" TEXT NOT NULL DEFAULT 'LOW',
    "rawText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsArticle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT,
    "status" TEXT NOT NULL,
    "itemsFound" INTEGER NOT NULL DEFAULT 0,
    "itemsStored" INTEGER NOT NULL DEFAULT 0,
    "tokensUsed" INTEGER,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "username" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeeklyReview" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weekStart" TIMESTAMP(3) NOT NULL,
    "weekEnd" TIMESTAMP(3) NOT NULL,
    "summary" TEXT NOT NULL,
    "suggestions" JSONB NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'fallback',
    "metrics" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WeeklyReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoachConversation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoachConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoachMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sharedContext" JSONB,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoachMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREVIEW',
    "rows" JSONB NOT NULL,
    "errorSummary" TEXT,
    "fileName" TEXT,
    "fileUrl" TEXT,
    "checksum" TEXT NOT NULL,
    "committed" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "plan" "SubscriptionPlan" NOT NULL DEFAULT 'FREE',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "paymentProvider" "PaymentProvider",
    "providerCustomerId" TEXT,
    "providerSubscriptionId" TEXT,
    "currentPeriodStart" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "gracePeriodEndsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "provider" "PaymentProvider" NOT NULL,
    "providerPaymentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "invoiceUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedEvent" (
    "id" TEXT NOT NULL,
    "provider" "PaymentProvider" NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Instrument" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "pipSize" DOUBLE PRECISION NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isMajor" BOOLEAN NOT NULL DEFAULT false,
    "contractSize" DOUBLE PRECISION,
    "volumeMin" DOUBLE PRECISION,
    "volumeMax" DOUBLE PRECISION,
    "volumeStep" DOUBLE PRECISION,
    "commissionPerLot" DOUBLE PRECISION,
    "swapLong" DOUBLE PRECISION,
    "swapShort" DOUBLE PRECISION,
    "digits" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Instrument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Candle" (
    "id" TEXT NOT NULL,
    "instrumentId" TEXT NOT NULL,
    "granularity" TEXT NOT NULL,
    "time" TIMESTAMP(3) NOT NULL,
    "open" DOUBLE PRECISION NOT NULL,
    "high" DOUBLE PRECISION NOT NULL,
    "low" DOUBLE PRECISION NOT NULL,
    "close" DOUBLE PRECISION NOT NULL,
    "volume" DOUBLE PRECISION,
    "bid" DOUBLE PRECISION,
    "ask" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Candle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketDataStatus" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "lastErrorAt" TIMESTAMP(3),
    "lastError" TEXT,
    "requestsToday" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketDataStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HourlyVolatilityStat" (
    "id" TEXT NOT NULL,
    "instrumentId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "hourUtc" INTEGER NOT NULL,
    "avgAtrPercent" DOUBLE PRECISION NOT NULL,
    "p20" DOUBLE PRECISION NOT NULL,
    "p50" DOUBLE PRECISION NOT NULL,
    "p80" DOUBLE PRECISION NOT NULL,
    "sampleDays" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HourlyVolatilityStat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketCondition" (
    "id" TEXT NOT NULL,
    "instrumentId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "rating" TEXT NOT NULL,
    "factors" JSONB NOT NULL,
    "reasons" JSONB NOT NULL,
    "meta" JSONB,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketCondition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketFavorite" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "instrumentId" TEXT NOT NULL,
    "lastAlertAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketFavorite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrokerInstrumentMap" (
    "id" TEXT NOT NULL,
    "broker" TEXT NOT NULL,
    "brokerSymbol" TEXT NOT NULL,
    "instrumentId" TEXT,
    "isOtc" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrokerInstrumentMap_pkey" PRIMARY KEY ("id")
);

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

-- CreateTable
CREATE TABLE "Mt5Connection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "agentVersion" TEXT,
    "terminalInfo" JSONB,
    "symbolMapRules" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastHandshakeAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "lastSyncDurationMs" INTEGER,
    "syncNowRequested" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5Connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5Account" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mt5Login" TEXT NOT NULL,
    "mt5AccountName" TEXT,
    "brokerName" TEXT,
    "server" TEXT,
    "currency" TEXT NOT NULL,
    "balance" DECIMAL(18,2) NOT NULL,
    "equity" DECIMAL(18,2) NOT NULL,
    "margin" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "freeMargin" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "marginLevel" DECIMAL(10,2),
    "leverage" INTEGER,
    "tradeMode" TEXT,
    "accountStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "riskGuardAccountId" TEXT,
    "isMapped" BOOLEAN NOT NULL DEFAULT false,
    "lastDealTime" TIMESTAMP(3),
    "lastDealTicket" TEXT,
    "lastSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5Position" (
    "id" TEXT NOT NULL,
    "mt5AccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ticket" TEXT NOT NULL,
    "positionId" TEXT,
    "symbolRaw" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "direction" "ForexDirection" NOT NULL,
    "volumeLots" DECIMAL(12,2) NOT NULL,
    "entryPrice" DECIMAL(18,8) NOT NULL,
    "currentPrice" DECIMAL(18,8),
    "stopLoss" DECIMAL(18,8),
    "takeProfit" DECIMAL(18,8),
    "openTime" TIMESTAMP(3) NOT NULL,
    "profit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "swap" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "commission" DECIMAL(18,2),
    "magic" TEXT,
    "comment" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "seenAbsentCount" INTEGER NOT NULL DEFAULT 0,
    "syncedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5Position_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5Order" (
    "id" TEXT NOT NULL,
    "mt5AccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ticket" TEXT NOT NULL,
    "symbolRaw" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "orderType" TEXT NOT NULL,
    "volumeLots" DECIMAL(12,2) NOT NULL,
    "priceOpen" DECIMAL(18,8),
    "priceCurrent" DECIMAL(18,8),
    "stopLoss" DECIMAL(18,8),
    "takeProfit" DECIMAL(18,8),
    "timeSetup" TIMESTAMP(3),
    "magic" TEXT,
    "comment" TEXT,
    "state" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5Deal" (
    "id" TEXT NOT NULL,
    "mt5AccountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dealTicket" TEXT NOT NULL,
    "orderId" TEXT,
    "positionId" TEXT,
    "symbolRaw" TEXT,
    "symbol" TEXT,
    "dealType" TEXT NOT NULL,
    "entryType" TEXT,
    "volumeLots" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "price" DECIMAL(18,8),
    "profit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "commission" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "swap" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "fee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "executedAt" TIMESTAMP(3) NOT NULL,
    "brokerTimeRaw" TIMESTAMP(3),
    "brokerComment" TEXT,
    "journalTradeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mt5Deal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5SymbolSpec" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "symbolRaw" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "base" TEXT,
    "quote" TEXT,
    "contractSize" DECIMAL(18,4),
    "digits" INTEGER,
    "point" DECIMAL(12,8),
    "tickSize" DECIMAL(12,8),
    "tickValue" DECIMAL(18,8),
    "volumeMin" DECIMAL(12,2),
    "volumeMax" DECIMAL(12,2),
    "volumeStep" DECIMAL(12,2),
    "tradeMode" TEXT,
    "marginInitial" DECIMAL(10,4),
    "description" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "source" TEXT NOT NULL DEFAULT 'MT5_AGENT',
    "validationStatus" TEXT NOT NULL DEFAULT 'VALID',
    "lastValidatedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5SymbolSpec_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5SpecRevision" (
    "id" TEXT NOT NULL,
    "specId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "changes" JSONB NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mt5SpecRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5Quote" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "symbolRaw" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "bid" DECIMAL(18,8),
    "ask" DECIMAL(18,8),
    "last" DECIMAL(18,8),
    "spreadPips" DOUBLE PRECISION,
    "tickTime" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5Quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5Candle" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "timeframe" TEXT NOT NULL,
    "time" TIMESTAMP(3) NOT NULL,
    "open" DECIMAL(18,8) NOT NULL,
    "high" DECIMAL(18,8) NOT NULL,
    "low" DECIMAL(18,8) NOT NULL,
    "close" DECIMAL(18,8) NOT NULL,
    "tickVolume" INTEGER,
    "spread" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mt5Candle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5SyncSession" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "stats" JSONB,
    "error" TEXT,
    "agentVersion" TEXT,

    CONSTRAINT "Mt5SyncSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5SyncCheckpoint" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mt5SyncCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mt5AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "connectionId" TEXT,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "ip" TEXT,
    "agentVersion" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mt5AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE INDEX "Authenticator_userId_idx" ON "Authenticator"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Authenticator_userId_providerAccountId_key" ON "Authenticator"("userId", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_sessionToken_key" ON "AuthSession"("sessionToken");

-- CreateIndex
CREATE INDEX "AuthSession_userId_idx" ON "AuthSession"("userId");

-- CreateIndex
CREATE INDEX "AuthSession_expires_idx" ON "AuthSession"("expires");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE INDEX "VerificationToken_identifier_idx" ON "VerificationToken"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX "PasswordReset_token_key" ON "PasswordReset"("token");

-- CreateIndex
CREATE INDEX "PasswordReset_userId_idx" ON "PasswordReset"("userId");

-- CreateIndex
CREATE INDEX "PasswordReset_token_idx" ON "PasswordReset"("token");

-- CreateIndex
CREATE INDEX "TradingAccount_userId_idx" ON "TradingAccount"("userId");

-- CreateIndex
CREATE INDEX "TradingAccount_userId_isArchived_idx" ON "TradingAccount"("userId", "isArchived");

-- CreateIndex
CREATE INDEX "Transaction_tradingAccountId_occurredAt_idx" ON "Transaction"("tradingAccountId", "occurredAt");

-- CreateIndex
CREATE INDEX "Transaction_importBatchId_idx" ON "Transaction"("importBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "Transaction_tradingAccountId_source_externalId_key" ON "Transaction"("tradingAccountId", "source", "externalId");

-- CreateIndex
CREATE INDEX "Strategy_userId_idx" ON "Strategy"("userId");

-- CreateIndex
CREATE INDEX "Strategy_userId_isValidated_idx" ON "Strategy"("userId", "isValidated");

-- CreateIndex
CREATE UNIQUE INDEX "Strategy_userId_name_key" ON "Strategy"("userId", "name");

-- CreateIndex
CREATE INDEX "Trade_userId_openedAt_idx" ON "Trade"("userId", "openedAt");

-- CreateIndex
CREATE INDEX "Trade_tradingAccountId_openedAt_idx" ON "Trade"("tradingAccountId", "openedAt");

-- CreateIndex
CREATE INDEX "Trade_userId_result_idx" ON "Trade"("userId", "result");

-- CreateIndex
CREATE INDEX "Trade_userId_asset_idx" ON "Trade"("userId", "asset");

-- CreateIndex
CREATE INDEX "Trade_strategyId_idx" ON "Trade"("strategyId");

-- CreateIndex
CREATE INDEX "Trade_market_openedAt_idx" ON "Trade"("market", "openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Trade_userId_source_externalId_key" ON "Trade"("userId", "source", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "ForexTradeDetail_tradeId_key" ON "ForexTradeDetail"("tradeId");

-- CreateIndex
CREATE INDEX "ForexTradeDetail_instrumentId_idx" ON "ForexTradeDetail"("instrumentId");

-- CreateIndex
CREATE INDEX "ForexTradeDetail_direction_idx" ON "ForexTradeDetail"("direction");

-- CreateIndex
CREATE INDEX "RiskProfile_userId_idx" ON "RiskProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RiskProfile_userId_tradingAccountId_key" ON "RiskProfile"("userId", "tradingAccountId");

-- CreateIndex
CREATE INDEX "StakingPlan_userId_idx" ON "StakingPlan"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "StakingPlan_userId_name_key" ON "StakingPlan"("userId", "name");

-- CreateIndex
CREATE INDEX "TradingSession_userId_startedAt_idx" ON "TradingSession"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "TradingSession_tradingAccountId_startedAt_idx" ON "TradingSession"("tradingAccountId", "startedAt");

-- CreateIndex
CREATE INDEX "Goal_userId_status_idx" ON "Goal"("userId", "status");

-- CreateIndex
CREATE INDEX "Goal_userId_type_startDate_idx" ON "Goal"("userId", "type", "startDate");

-- CreateIndex
CREATE INDEX "Lockout_userId_expiresAt_idx" ON "Lockout"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "Lockout_userId_reason_idx" ON "Lockout"("userId", "reason");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_userId_entity_entityId_idx" ON "AuditLog"("userId", "entity", "entityId");

-- CreateIndex
CREATE INDEX "TiltEvent_userId_createdAt_idx" ON "TiltEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "TiltEvent_userId_level_idx" ON "TiltEvent"("userId", "level");

-- CreateIndex
CREATE INDEX "CancelledTradeAttempt_userId_createdAt_idx" ON "CancelledTradeAttempt"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "BalanceCheck_userId_checkedAt_idx" ON "BalanceCheck"("userId", "checkedAt");

-- CreateIndex
CREATE INDEX "BalanceCheck_tradingAccountId_checkedAt_idx" ON "BalanceCheck"("tradingAccountId", "checkedAt");

-- CreateIndex
CREATE INDEX "BalanceCheck_userId_resolution_idx" ON "BalanceCheck"("userId", "resolution");

-- CreateIndex
CREATE INDEX "WithdrawalRule_userId_isActive_idx" ON "WithdrawalRule"("userId", "isActive");

-- CreateIndex
CREATE INDEX "WithdrawalRule_tradingAccountId_idx" ON "WithdrawalRule"("tradingAccountId");

-- CreateIndex
CREATE INDEX "WithdrawalRule_userId_frequency_idx" ON "WithdrawalRule"("userId", "frequency");

-- CreateIndex
CREATE INDEX "DailyScore_userId_date_idx" ON "DailyScore"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DailyScore_userId_date_key" ON "DailyScore"("userId", "date");

-- CreateIndex
CREATE INDEX "NewsEvent_scheduledAt_idx" ON "NewsEvent"("scheduledAt");

-- CreateIndex
CREATE INDEX "NewsEvent_currency_scheduledAt_idx" ON "NewsEvent"("currency", "scheduledAt");

-- CreateIndex
CREATE INDEX "NewsEvent_impact_scheduledAt_idx" ON "NewsEvent"("impact", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "NewsEvent_source_scheduledAt_title_key" ON "NewsEvent"("source", "scheduledAt", "title");

-- CreateIndex
CREATE UNIQUE INDEX "NewsArticle_contentHash_key" ON "NewsArticle"("contentHash");

-- CreateIndex
CREATE INDEX "NewsArticle_publishedAt_idx" ON "NewsArticle"("publishedAt");

-- CreateIndex
CREATE INDEX "NewsArticle_impact_publishedAt_idx" ON "NewsArticle"("impact", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "NewsArticle_source_url_key" ON "NewsArticle"("source", "url");

-- CreateIndex
CREATE INDEX "AgentRun_kind_startedAt_idx" ON "AgentRun"("kind", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLink_userId_key" ON "TelegramLink"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLink_chatId_key" ON "TelegramLink"("chatId");

-- CreateIndex
CREATE INDEX "WeeklyReview_userId_weekStart_idx" ON "WeeklyReview"("userId", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "WeeklyReview_userId_weekStart_key" ON "WeeklyReview"("userId", "weekStart");

-- CreateIndex
CREATE INDEX "CoachConversation_userId_updatedAt_idx" ON "CoachConversation"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "CoachMessage_conversationId_createdAt_idx" ON "CoachMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "ImportBatch_userId_createdAt_idx" ON "ImportBatch"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ImportBatch_userId_checksum_key" ON "ImportBatch"("userId", "checksum");

-- CreateIndex
CREATE INDEX "Subscription_userId_status_idx" ON "Subscription"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_userId_key" ON "Subscription"("userId");

-- CreateIndex
CREATE INDEX "Payment_userId_createdAt_idx" ON "Payment"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_provider_providerPaymentId_idx" ON "Payment"("provider", "providerPaymentId");

-- CreateIndex
CREATE INDEX "ProcessedEvent_provider_processedAt_idx" ON "ProcessedEvent"("provider", "processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessedEvent_provider_eventId_key" ON "ProcessedEvent"("provider", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "Instrument_symbol_key" ON "Instrument"("symbol");

-- CreateIndex
CREATE INDEX "Candle_instrumentId_granularity_time_idx" ON "Candle"("instrumentId", "granularity", "time" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Candle_instrumentId_granularity_time_key" ON "Candle"("instrumentId", "granularity", "time");

-- CreateIndex
CREATE UNIQUE INDEX "HourlyVolatilityStat_instrumentId_weekday_hourUtc_key" ON "HourlyVolatilityStat"("instrumentId", "weekday", "hourUtc");

-- CreateIndex
CREATE UNIQUE INDEX "MarketCondition_instrumentId_key" ON "MarketCondition"("instrumentId");

-- CreateIndex
CREATE INDEX "MarketFavorite_userId_idx" ON "MarketFavorite"("userId");

-- CreateIndex
CREATE INDEX "MarketFavorite_instrumentId_idx" ON "MarketFavorite"("instrumentId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketFavorite_userId_instrumentId_key" ON "MarketFavorite"("userId", "instrumentId");

-- CreateIndex
CREATE UNIQUE INDEX "BrokerInstrumentMap_broker_brokerSymbol_key" ON "BrokerInstrumentMap"("broker", "brokerSymbol");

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

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Connection_tokenHash_key" ON "Mt5Connection"("tokenHash");

-- CreateIndex
CREATE INDEX "Mt5Connection_userId_status_idx" ON "Mt5Connection"("userId", "status");

-- CreateIndex
CREATE INDEX "Mt5Account_userId_idx" ON "Mt5Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Account_connectionId_mt5Login_key" ON "Mt5Account"("connectionId", "mt5Login");

-- CreateIndex
CREATE INDEX "Mt5Position_userId_status_idx" ON "Mt5Position"("userId", "status");

-- CreateIndex
CREATE INDEX "Mt5Position_mt5AccountId_symbol_idx" ON "Mt5Position"("mt5AccountId", "symbol");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Position_mt5AccountId_ticket_key" ON "Mt5Position"("mt5AccountId", "ticket");

-- CreateIndex
CREATE INDEX "Mt5Order_userId_idx" ON "Mt5Order"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Order_mt5AccountId_ticket_key" ON "Mt5Order"("mt5AccountId", "ticket");

-- CreateIndex
CREATE INDEX "Mt5Deal_userId_executedAt_idx" ON "Mt5Deal"("userId", "executedAt");

-- CreateIndex
CREATE INDEX "Mt5Deal_mt5AccountId_positionId_idx" ON "Mt5Deal"("mt5AccountId", "positionId");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Deal_mt5AccountId_dealTicket_key" ON "Mt5Deal"("mt5AccountId", "dealTicket");

-- CreateIndex
CREATE INDEX "Mt5SymbolSpec_userId_idx" ON "Mt5SymbolSpec"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5SymbolSpec_connectionId_symbol_key" ON "Mt5SymbolSpec"("connectionId", "symbol");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5SpecRevision_specId_version_key" ON "Mt5SpecRevision"("specId", "version");

-- CreateIndex
CREATE INDEX "Mt5Quote_userId_idx" ON "Mt5Quote"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Quote_connectionId_symbol_key" ON "Mt5Quote"("connectionId", "symbol");

-- CreateIndex
CREATE INDEX "Mt5Candle_connectionId_symbol_timeframe_idx" ON "Mt5Candle"("connectionId", "symbol", "timeframe");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5Candle_connectionId_symbol_timeframe_time_key" ON "Mt5Candle"("connectionId", "symbol", "timeframe", "time");

-- CreateIndex
CREATE INDEX "Mt5SyncSession_connectionId_startedAt_idx" ON "Mt5SyncSession"("connectionId", "startedAt");

-- CreateIndex
CREATE INDEX "Mt5SyncSession_userId_startedAt_idx" ON "Mt5SyncSession"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "Mt5SyncCheckpoint_userId_idx" ON "Mt5SyncCheckpoint"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Mt5SyncCheckpoint_connectionId_kind_scopeKey_key" ON "Mt5SyncCheckpoint"("connectionId", "kind", "scopeKey");

-- CreateIndex
CREATE INDEX "Mt5AuditLog_userId_createdAt_idx" ON "Mt5AuditLog"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Authenticator" ADD CONSTRAINT "Authenticator_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationToken" ADD CONSTRAINT "VerificationToken_identifier_fkey" FOREIGN KEY ("identifier") REFERENCES "User"("email") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingAccount" ADD CONSTRAINT "TradingAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Strategy" ADD CONSTRAINT "Strategy_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "Strategy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexTradeDetail" ADD CONSTRAINT "ForexTradeDetail_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexTradeDetail" ADD CONSTRAINT "ForexTradeDetail_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForexTradeDetail" ADD CONSTRAINT "ForexTradeDetail_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "ForexStrategy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RiskProfile" ADD CONSTRAINT "RiskProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RiskProfile" ADD CONSTRAINT "RiskProfile_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StakingPlan" ADD CONSTRAINT "StakingPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingSession" ADD CONSTRAINT "TradingSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingSession" ADD CONSTRAINT "TradingSession_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Goal" ADD CONSTRAINT "Goal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lockout" ADD CONSTRAINT "Lockout_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TiltEvent" ADD CONSTRAINT "TiltEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TiltEvent" ADD CONSTRAINT "TiltEvent_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CancelledTradeAttempt" ADD CONSTRAINT "CancelledTradeAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceCheck" ADD CONSTRAINT "BalanceCheck_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceCheck" ADD CONSTRAINT "BalanceCheck_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRule" ADD CONSTRAINT "WithdrawalRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRule" ADD CONSTRAINT "WithdrawalRule_tradingAccountId_fkey" FOREIGN KEY ("tradingAccountId") REFERENCES "TradingAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyScore" ADD CONSTRAINT "DailyScore_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeeklyReview" ADD CONSTRAINT "WeeklyReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoachConversation" ADD CONSTRAINT "CoachConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoachMessage" ADD CONSTRAINT "CoachMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CoachConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Candle" ADD CONSTRAINT "Candle_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HourlyVolatilityStat" ADD CONSTRAINT "HourlyVolatilityStat_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCondition" ADD CONSTRAINT "MarketCondition_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketFavorite" ADD CONSTRAINT "MarketFavorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketFavorite" ADD CONSTRAINT "MarketFavorite_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrokerInstrumentMap" ADD CONSTRAINT "BrokerInstrumentMap_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "Instrument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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

-- AddForeignKey
ALTER TABLE "Mt5Connection" ADD CONSTRAINT "Mt5Connection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Account" ADD CONSTRAINT "Mt5Account_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Account" ADD CONSTRAINT "Mt5Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Account" ADD CONSTRAINT "Mt5Account_riskGuardAccountId_fkey" FOREIGN KEY ("riskGuardAccountId") REFERENCES "TradingAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Position" ADD CONSTRAINT "Mt5Position_mt5AccountId_fkey" FOREIGN KEY ("mt5AccountId") REFERENCES "Mt5Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Position" ADD CONSTRAINT "Mt5Position_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Order" ADD CONSTRAINT "Mt5Order_mt5AccountId_fkey" FOREIGN KEY ("mt5AccountId") REFERENCES "Mt5Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Order" ADD CONSTRAINT "Mt5Order_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Deal" ADD CONSTRAINT "Mt5Deal_mt5AccountId_fkey" FOREIGN KEY ("mt5AccountId") REFERENCES "Mt5Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Deal" ADD CONSTRAINT "Mt5Deal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5SymbolSpec" ADD CONSTRAINT "Mt5SymbolSpec_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5SymbolSpec" ADD CONSTRAINT "Mt5SymbolSpec_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5SpecRevision" ADD CONSTRAINT "Mt5SpecRevision_specId_fkey" FOREIGN KEY ("specId") REFERENCES "Mt5SymbolSpec"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Quote" ADD CONSTRAINT "Mt5Quote_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Quote" ADD CONSTRAINT "Mt5Quote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Candle" ADD CONSTRAINT "Mt5Candle_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5Candle" ADD CONSTRAINT "Mt5Candle_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5SyncSession" ADD CONSTRAINT "Mt5SyncSession_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5SyncCheckpoint" ADD CONSTRAINT "Mt5SyncCheckpoint_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5AuditLog" ADD CONSTRAINT "Mt5AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mt5AuditLog" ADD CONSTRAINT "Mt5AuditLog_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Mt5Connection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

