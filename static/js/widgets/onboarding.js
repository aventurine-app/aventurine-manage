'use strict';

// ─── onboarding.js ────────────────────────────────────────────────────────────
// First-run setup, launched from the Dashboard's hero CTA on a database with no
// user data (GET /api/onboarding computes that from data, not a flag — see
// handlers/onboarding.js).
//
// This flow is the inverse of the usual finance-app setup wizard. Those require
// the user to define a data model — name your accounts, build your category list
// — before they have used the app. Here the user answers ONE question and
// supplies one file; everything else is derived from it and shown back for
// confirmation:
//
//   1. "Which account is this coming from?"  — pre-named starter accounts
//      (seeded hidden; see seed.js DEFAULT_BALANCE_COLUMNS) plus "Something
//      else". Account names are user-specific, so this is the one thing asked and
//      the one thing never inferred from the file: a bank's name in a filename
//      does not identify which account the user means, and someone who changes
//      banks mid-year still has one logical "Checking".
//   2. The file goes through the ordinary import (widgets/txfileimport.js) —
//      same modal, parser, mapping step and row preview, the account question
//      being its first step. Committing it is what ADOPTS (or creates) the
//      account, so backing out leaves nothing behind.
//   3. "Here's what we found. Does this look right?" — the import summary, with
//      the user's merchants in their categories.
//   4. Offer the next account, or finish.
//
// The category taxonomy is NOT part of this. It ships as a fixed set the
// on-device categorizer targets, so a user-invented taxonomy would leave the
// lexicon and classifier with no matching keys and drop cold-start
// categorization to zero. Personalization there is subtractive (unused
// categories are ignored) and happens through use rather than up-front
// questions.
//
// Skipping is always available and leads to a fully working app: the ordinary
// Dashboard with its per-card empty-state CTAs into each page.

(function () {
    const Onboarding = (() => {

        async function dismiss() {
            try {
                await apiFetch('/api/app-settings/onboarding_dismissed', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ value: 'on' }),
                });
            } catch {
                // A failed dismissal is harmless: the invitation reappears, and
                // the dashboard underneath works either way.
            }
        }

        // ── Flow ──────────────────────────────────────────────────────────────────
        // One modal, start to finish: the import wizard in its first-run mode
        // (TxFileImport.run({ firstRun })), whose Account step is the tile
        // question above and whose Done step loops back to it for the next
        // account. The only way to skip is the modal's ×; first run must always
        // be skippable, so if that × ever goes, skipping has to reappear in
        // the Account step.
        function start({ onFinished = null } = {}) {
            TxFileImport.run({
                firstRun: true,
                onFinish: async ({ imported, skipped }) => {
                    // Skipping is remembered so relaunching doesn't nag;
                    // completing needs no flag, because a database with data is
                    // never fresh.
                    if (skipped) await dismiss();
                    if (onFinished) onFinished({ imported, skipped });
                },
            });
        }

        return { start };
    })();

    window.Onboarding = Onboarding;
}());
