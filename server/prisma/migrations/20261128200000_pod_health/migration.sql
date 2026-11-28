-- CreateTable
CREATE TABLE "health_samples" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "timestamp" INTEGER NOT NULL,
    "metric" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "value" REAL NOT NULL
);

-- CreateTable
CREATE TABLE "health_events" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "timestamp" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT
);

-- CreateIndex
CREATE INDEX "health_samples_timestamp_idx" ON "health_samples"("timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "health_samples_metric_side_timestamp_key" ON "health_samples"("metric", "side", "timestamp");

-- CreateIndex
CREATE INDEX "health_events_timestamp_idx" ON "health_events"("timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "health_events_kind_timestamp_key" ON "health_events"("kind", "timestamp");

