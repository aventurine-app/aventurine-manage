'use strict';

// ─── Aventurine account (Preferences → Account) ─────────────────────────────
// Sign in, sign out and the subscription's status. Every decision is made in
// the main process (electron/license.js); this file draws the state it gets
// from window.Subscription (core/subscription.js) and sends the user's email
// and code over the electronLicense bridge (preload.js).
//
// Three views, one at a time (data-account-view in chrome.html):
//   email      signed out: type an email, get a code
//   code       a code was asked for: type it in
//   signed-in  who is signed in and what the subscription is doing
// Only "code" is local to this page: the email waiting for its code. Leaving
// the page drops it, and the user asks for a new code, which is harmless.
//
// Preferences → Account re-checks the subscription each time the tab comes
// into view (settings.js announces it), so the status line is current, and
// its Manage button opens Paddle's customer portal in the browser. The sign-in
// page has no Manage; its Check Now re-checks by hand.
//
// In a plain browser the bridge is absent and the tab's section stays empty.

(function () {
    const license = window.electronLicense;
    const section = document.querySelector('[data-account-section]');
    if (!license || !section || !window.Subscription) return;

    const views       = section.querySelectorAll('[data-account-view]');
    const emailForm   = section.querySelector('form[data-account-view="email"]');
    const codeForm    = section.querySelector('form[data-account-view="code"]');
    const emailInput  = section.querySelector('[data-account-email]');
    const codeInput   = section.querySelector('[data-account-code]');
    const codeDesc    = section.querySelector('[data-account-code-desc]');
    const sendBtn     = section.querySelector('[data-account-send]');
    const verifyBtn   = section.querySelector('[data-account-verify]');
    const restartBtn  = section.querySelector('[data-account-restart]');
    const emailText   = section.querySelector('[data-account-email-text]');
    const statusText  = section.querySelector('[data-account-status]');
    const checkBtn    = section.querySelector('[data-account-check]');
    const checkLabel  = checkBtn ? checkBtn.textContent : '';
    const manageBtn   = section.querySelector('[data-account-manage]');
    const signOutBtn  = section.querySelector('[data-account-signout]');
    const pricingBtns = section.querySelectorAll('[data-account-pricing]');
    // The sign-in page's trial block sits outside the card, so look page-wide.
    const trialBtns   = document.querySelectorAll('[data-account-trial]');
    // Shown only while asking for an email: not mid-code, and not to someone
    // signed in whose subscription lapsed (their status row has See Plans).
    const trialBlock  = document.querySelector('[data-account-trial-block]');
    const errorRow    = section.querySelector('[data-account-error-row]');
    const errorText   = section.querySelector('[data-account-error]');

    const ERRORS = {
        offline:       I18N.t('Couldn’t reach Aventurine. Check your internet connection and try again.'),
        server:        I18N.t('Something went wrong on our side. Try again in a few minutes.'),
        rate_limited:  I18N.t('Too many tries. Wait a minute and try again.'),
        invalid_email: I18N.t('Enter a valid email address.'),
        invalid_code:  I18N.t('That code didn’t work. Check it and try again, or ask for a new one.'),
        bad_license:   I18N.t('This version of Aventurine Manage can’t read your license. Update the app and try again.'),
        // Asking for a code (the server says whether the address can sign in).
        // The trial and plans buttons sit just below on the sign-in page.
        not_found:     (email) => I18N.t('We couldn’t find a subscription for {email}. Check that the spelling is identical to the address on your subscription receipt. If you’ve just subscribed, wait a minute and try again.', { email }),
        inactive:      (email) => I18N.t('The subscription for {email} has ended. You can start a new one from our plans.', { email }),
        // Manage (Paddle's customer portal).
        no_billing:          I18N.t('Your access is complimentary, so there’s no billing to manage.'),
        billing_unavailable: I18N.t('Couldn’t open your billing page just now. Try again in a few minutes.'),
        signed_out:          I18N.t('This computer was signed out. Sign in again to manage your subscription.'),
    };

    let pendingEmail = null;
    let current = null;
    let autoSubmitted = '';   // the last code auto-submitted (codeInput's input handler)

    const longDate = (ms) => new Date(ms).toLocaleDateString(I18N.locale, { dateStyle: 'long' });

    // `email` fills in the messages that name the address (not_found, inactive).
    function showError(code, email) {
        const message = code ? (ERRORS[code] || ERRORS.server) : '';
        errorText.textContent = typeof message === 'function' ? message(email || I18N.t('this address')) : message;
        errorRow.hidden = !code;
    }

    const TIER_NAMES = { basic: 'Basic', pro: 'Pro' };

    // One sentence on the subscription, then when it was last confirmed.
    function describe(s) {
        if (!s.email) return I18N.t('Checking your subscription…');
        let line;
        if (s.unlocked) {
            const name = TIER_NAMES[s.tier] || I18N.t('Active');
            if (s.status === 'complimentary') line = I18N.t('{name}, complimentary.', { name });
            else if (s.cancelsAt) line = I18N.t('{name}, until {date}. It won’t renew.', { name, date: longDate(s.cancelsAt) });
            else if (s.status === 'past_due') line = I18N.t('{name}. Your last payment didn’t go through, so Paddle will try again. Choose Manage to update your card.', { name });
            else if (s.status === 'trialing') line = s.renewsAt
                ? I18N.t('{name}, free trial until {date}.', { name, date: longDate(s.renewsAt) })
                : I18N.t('{name}, free trial.', { name });
            else line = s.renewsAt ? I18N.t('{name}. Renews on {date}.', { name, date: longDate(s.renewsAt) }) : `${name}.`;
            if (s.tier === 'basic') line += ` ${I18N.t('Aventurine Planner comes with Pro.')}`;
        } else if (s.active) {
            line = I18N.t('Not confirmed for 30 days. Connect to the internet and choose Check Now to open Aventurine Manage again.');
        } else {
            line = I18N.t('No active subscription. Aventurine Manage needs a Basic or Pro subscription.');
        }
        if (s.checking) return `${line} ${I18N.t('Checking…')}`;
        if (s.error && s.unlocked) return `${line} ${I18N.t('Couldn’t check just now; this computer stays signed in until {date}.', { date: longDate(s.validUntil) })}`;
        return `${line} ${I18N.t('Last checked {date}.', { date: longDate(s.checkedAt) })}`;
    }

    function render(s) {
        current = s;
        const view = s.signedIn ? 'signed-in' : (pendingEmail ? 'code' : 'email');
        views.forEach(el => { el.hidden = el.dataset.accountView !== view; });
        if (trialBlock) trialBlock.hidden = view !== 'email';

        if (view === 'signed-in') {
            pendingEmail = null;
            emailText.textContent = s.email || '';
            statusText.textContent = describe(s);
            if (checkBtn) {
                checkBtn.disabled = s.checking;
                checkBtn.textContent = s.checking ? I18N.t('Checking…') : checkLabel;
            }
            // Complimentary and beta access was never billed by Paddle.
            if (manageBtn) manageBtn.hidden = s.status === 'complimentary';
            // The status row's See Plans: when there's nothing active, or
            // Basic, which can move up to Pro.
            pricingBtns.forEach(btn => {
                if (btn.closest('[data-account-view="signed-in"]')) btn.hidden = Boolean(s.email && s.active && s.paidTier === 'pro');
            });
            // A failed background check is said in the status line, not as an error.
            if (s.error && !s.unlocked && s.email) showError(s.error);
        }
    }

    // Runs a bridge action with its button busy, and shows its error if any
    // (unless `quietError` says the caller handles that one). Returns the
    // bridge's answer, { ok, error?, ... }.
    async function run(button, busyLabel, action, { quietError, email } = {}) {
        const label = button.textContent;
        button.disabled = true;
        button.textContent = busyLabel;
        showError(null);
        try {
            const result = await action();
            if (!result.ok && result.error !== quietError) showError(result.error, email);
            return result;
        } catch (err) {
            console.error('[account]', err);
            showError('server');
            return { ok: false, error: 'server' };
        } finally {
            button.disabled = false;
            button.textContent = label;
        }
    }

    emailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = emailInput.value.trim();
        if (!email || !emailInput.checkValidity()) {
            showError('invalid_email');
            emailInput.focus();
            return;
        }
        const result = await run(sendBtn, I18N.t('Sending…'), () => license.requestCode(email), { quietError: 'too_many_codes', email });
        // Three codes in 10 minutes already: no new one, but the newest still
        // works, so go on to the code step and say so.
        if (!result.ok && result.error !== 'too_many_codes') {
            emailInput.focus();
            return;
        }
        pendingEmail = email;
        autoSubmitted = '';
        if (result.error === 'too_many_codes') {
            // The address in bold, built as nodes so it is never parsed as HTML:
            // the sentence is split at its {email} placeholder.
            const strong = document.createElement('strong');
            strong.textContent = email;
            const [before, after = ''] = I18N.t('We’ve already sent 3 codes to {email} in the last 10 minutes. '
                + 'Enter the newest one, or wait a few minutes and ask again.').split('{email}');
            codeDesc.replaceChildren(before, strong, after);
        } else if (result.sent) {
            codeDesc.textContent = I18N.t('We sent a 6-digit code to {email}. It expires in 10 minutes. If it isn’t in your inbox, check your spam folder.', { email });
        } else {
            codeDesc.textContent = I18N.t('If {email} has an active Aventurine subscription, a 6-digit code is on its way. It expires in 10 minutes.', { email });
        }
        codeInput.value = '';
        render(current || { signedIn: false });
        codeInput.focus();
    });

    codeForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = codeInput.value.replace(/[\s-]/g, '');
        if (!/^\d{6}$/.test(code)) {
            showError('invalid_code');
            codeInput.focus();
            return;
        }
        if ((await run(verifyBtn, I18N.t('Signing in…'), () => license.verifyCode(pendingEmail, code))).ok) {
            pendingEmail = null;
            codeInput.value = '';
            UI.toast(I18N.t('Signed in to your Aventurine account.'));
        }
    });

    // Six digits typed or pasted signs in without a click. Only once per
    // value, so a wrong code isn't resent until it's edited, and never while
    // a check is already running. (autoSubmitted is declared with the state.)
    codeInput.addEventListener('input', () => {
        const code = codeInput.value.replace(/[\s-]/g, '');
        if (!/^\d{6}$/.test(code) || code === autoSubmitted || verifyBtn.disabled) return;
        autoSubmitted = code;
        codeForm.requestSubmit();
    });

    restartBtn.addEventListener('click', () => {
        pendingEmail = null;
        showError(null);
        render(current || { signedIn: false });
        emailInput.focus();
    });

    checkBtn?.addEventListener('click', () => {
        showError(null);
        license.check().catch(err => console.error('[account] check failed:', err));
    });

    manageBtn?.addEventListener('click', async () => {
        if ((await run(manageBtn, I18N.t('Opening…'), () => license.openPortal())).ok) {
            UI.toast(I18N.t('Your billing page opened in your browser.'));
        }
    });

    // Each time Preferences shows the Account tab, ask the server again. Not
    // more than once a minute: switching tabs back and forth shouldn't spend
    // the server's rate limit, and a check already running is reused anyway.
    const AUTO_CHECK_GAP_MS = 60 * 1000;
    let lastAutoCheck = 0;
    document.addEventListener('settings:tab-shown', (e) => {
        if (e.detail?.tab !== 'account' || !current?.signedIn) return;
        if (Date.now() - lastAutoCheck < AUTO_CHECK_GAP_MS) return;
        lastAutoCheck = Date.now();
        license.check().catch(err => console.error('[account] check failed:', err));
    });

    signOutBtn.addEventListener('click', async () => {
        showError(null);
        try {
            await license.signOut();
            emailInput.value = '';
            UI.toast(I18N.t('Signed out of your Aventurine account.'));
        } catch (err) {
            console.error('[account] sign-out failed:', err);
            showError('server');
        }
    });

    pricingBtns.forEach(btn => btn.addEventListener('click', () => {
        license.openPricingPage().catch(err => {
            console.error('[account] opening the pricing page failed:', err);
            UI.toast(I18N.t('Couldn’t open the pricing page.'), { type: 'error' });
        });
    }));

    trialBtns.forEach(btn => btn.addEventListener('click', () => {
        license.openTrialPage().catch(err => {
            console.error('[account] opening the trial checkout failed:', err);
            UI.toast(I18N.t('Couldn’t open the website.'), { type: 'error' });
        });
    }));

    Subscription.onState(render);
}());
