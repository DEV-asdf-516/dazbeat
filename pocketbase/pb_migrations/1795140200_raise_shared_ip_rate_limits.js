/// <reference path="../pb_data/types.d.ts" />
const FILE_RULE = {
  label: '*:file',
  audience: '',
  maxRequests: 600,
  duration: 10,
};
const GUEST_PLAYERS_LABEL = 'POST /api/dazbeat/charts/';
const RAISED_GUEST_PLAYERS_MAX_REQUESTS = 20;
const PREVIOUS_GUEST_PLAYERS_MAX_REQUESTS = 10;

function replaceSharedIpRules(app, { fileRules, guestPlayersMaxRequests }) {
  const settings = app.settings();
  const kept = settings.rateLimits.rules
    .map((rule) => ({
      label: String(rule.label),
      audience: String(rule.audience),
      maxRequests: rule.maxRequests,
      duration: rule.duration,
    }))
    .filter((rule) => !(rule.label === FILE_RULE.label && rule.audience === FILE_RULE.audience))
    .map((rule) =>
      rule.label === GUEST_PLAYERS_LABEL && rule.audience === ''
        ? { ...rule, maxRequests: guestPlayersMaxRequests }
        : rule,
    );
  unmarshal({ rateLimits: { rules: [...kept, ...fileRules] } }, settings);
  app.save(settings);
}

migrate(
  (app) =>
    replaceSharedIpRules(app, {
      fileRules: [FILE_RULE],
      guestPlayersMaxRequests: RAISED_GUEST_PLAYERS_MAX_REQUESTS,
    }),
  (app) =>
    replaceSharedIpRules(app, {
      fileRules: [],
      guestPlayersMaxRequests: PREVIOUS_GUEST_PLAYERS_MAX_REQUESTS,
    }),
);
