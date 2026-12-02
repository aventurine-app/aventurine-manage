-- Sign-in lookups that found no subscription (devices.js), as bare times.
--
-- Asking for a code tells the app whether the address has a subscription, so
-- a typo or the wrong address is caught at once. To keep that from being
-- used to check lists of addresses, the "not found" answers share an hourly
-- budget across everyone (LOOKUP_MISS_BUDGET); past it every request gets
-- the old answer that says nothing. Only the time is kept: no address, no
-- IP. The daily job drops rows older than a day.
CREATE TABLE device_lookup_misses (
    at  INTEGER NOT NULL
);
CREATE INDEX device_lookup_misses_at ON device_lookup_misses (at);
