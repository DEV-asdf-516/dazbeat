/// <reference path="../pb_data/types.d.ts" />
routerAdd(
  'GET',
  '/api/dazbeat/diagnostics/client-ip',
  (e) => {
    const header = (name) => e.request.header.get(name);
    return e.json(200, {
      remoteIP: e.remoteIP(),
      realIP: e.realIP(),
      headers: {
        'X-Forwarded-For': header('X-Forwarded-For'),
        'X-Real-IP': header('X-Real-IP'),
        'CF-Connecting-IP': header('CF-Connecting-IP'),
      },
    });
  },
  $apis.requireSuperuserAuth(),
);
