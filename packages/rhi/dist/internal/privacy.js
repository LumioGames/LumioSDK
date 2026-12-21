/** Only the listed operations participate in the privacy policy. */
export function privacyScopeOfFeature(feature) {
    switch (feature) {
        case 'ads.rewarded':
        case 'ads.interstitial':
        case 'ads.banner':
            return 'ads';
        case 'analytics.track':
        case 'analytics.flush':
            return 'analytics';
        case 'profile':
        case 'cloudSave.read':
        case 'cloudSave.write':
        case 'leaderboard.submit':
        case 'leaderboard.query':
        case 'leaderboard.openView':
        case 'friends.list':
        case 'friends.openView':
        case 'friends.presence':
        case 'chat.send':
        case 'chat.history':
        case 'chat.onMessage':
        case 'media.saveImage':
        case 'achievements.list':
        case 'achievements.unlock':
            return 'personal';
        default:
            return null;
    }
}
export const noPrivacyGate = Object.freeze({
    mode: 'none',
    gatedScopes: Object.freeze([]),
    autoPromptScopes: Object.freeze([]),
    allowAccountProbeBeforeConsent: true,
});
export const shellPrivacy = Object.freeze({ ...noPrivacyGate, mode: 'platform' });
/** Only let a native gesture update consent for the scope the driver is managing. */
export function autoPromptPrivacy({ privacy }, scope) {
    return privacy?.policy.gatedScopes.includes(scope) && privacy.policy.autoPromptScopes.includes(scope)
        ? privacy
        : undefined;
}
export function resolvePrivacyPolicy(driver, options) {
    if (driver.uiHints.shellHandlesPrivacy)
        return shellPrivacy;
    const external = driver.privacyForExternalAnalytics;
    if (external && !options.analytics && options.privacy !== 'required')
        return noPrivacyGate;
    const declared = driver.privacyPolicy;
    const override = options.privacyPolicy;
    const defaultMode = external ? 'required' : declared?.mode ?? driver.uiHints.privacy ?? 'none';
    const mode = override?.mode ?? (driver.uiHints.privacy === 'platform' ? 'platform' : options.privacy ?? defaultMode);
    if (mode === 'none')
        return noPrivacyGate;
    const gatedScopes = override?.gatedScopes ?? declared?.gatedScopes ?? [external ? 'analytics' : 'personal'];
    const autoPromptScopes = override?.autoPromptScopes ?? declared?.autoPromptScopes ?? (mode === 'platform' ? ['personal'] : []);
    return Object.freeze({
        mode,
        gatedScopes: Object.freeze([...gatedScopes]),
        autoPromptScopes: Object.freeze([...autoPromptScopes]),
        allowAccountProbeBeforeConsent: override?.allowAccountProbeBeforeConsent ??
            declared?.allowAccountProbeBeforeConsent ??
            !gatedScopes.includes('personal'),
    });
}
