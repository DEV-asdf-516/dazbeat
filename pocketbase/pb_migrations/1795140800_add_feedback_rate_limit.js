/// <reference path="../pb_data/types.d.ts" />
const FEEDBACK_RULE = {
  label: 'POST /api/dazbeat/feedback',
  audience: '',
  maxRequests: 5,
  duration: 600,
};

function readRules(settings) {
  return settings.rateLimits.rules.map((rule) => ({
    label: String(rule.label),
    audience: String(rule.audience),
    maxRequests: rule.maxRequests,
    duration: rule.duration,
  }));
}

function replaceFeedbackRules(app, added) {
  const settings = app.settings();
  const kept = readRules(settings).filter((rule) => rule.label !== FEEDBACK_RULE.label);
  unmarshal({ rateLimits: { rules: [...kept, ...added] } }, settings);
  app.save(settings);
}

migrate(
  (app) => replaceFeedbackRules(app, [FEEDBACK_RULE]),
  (app) => replaceFeedbackRules(app, []),
);
