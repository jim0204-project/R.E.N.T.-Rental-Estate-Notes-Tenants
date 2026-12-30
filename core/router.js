// 極簡的 Express 相容路由器：只實作 core/api.js 用到的部分。
// 雲端版（Cloudflare Durable Object）沒有 Node 的 http 伺服器，用這個把同一份路由跑起來。
//   app.get/post/put/delete(path | [paths], handler)   path 支援 :param
//   app.use((err, req, res, next) => ...)               錯誤處理
//   await app.handle({ method, url, headers, body })     → { status, headers, body }

function compile(path) {
  const keys = [];
  const pattern = String(path).replace(/\/+$/, '').split('/').map(segment => {
    if (segment.startsWith(':')) { keys.push(segment.slice(1)); return '([^/]+)'; }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/');
  return { regex: new RegExp(`^${pattern || ''}/?$`, 'i'), keys };
}

function parseQuery(search) {
  const query = {};
  for (const [key, value] of new URLSearchParams(search)) {
    if (key in query) query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    else query[key] = value;
  }
  return query;
}

function createRouter() {
  const routes = [];
  const errorHandlers = [];
  const app = {};

  for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
    app[method] = (paths, ...handlers) => {
      for (const path of Array.isArray(paths) ? paths : [paths]) for (const handler of handlers) routes.push({ method: method.toUpperCase(), ...compile(path), handler });
      return app;
    };
  }
  app.use = handler => { if (typeof handler === 'function' && handler.length === 4) errorHandlers.push(handler); return app; };

  function dispatch(req, res) {
    const fail = error => {
      if (res.finished) return;
      const handler = errorHandlers[0];
      if (!handler) { res.status(error.status || 500).json({ error: error.message || '伺服器錯誤' }); return; }
      try { handler(error, req, res, () => res.status(500).json({ error: '伺服器錯誤' })); } catch (inner) { res.status(500).json({ error: inner.message || '伺服器錯誤' }); }
    };
    const questionAt = req.url.indexOf('?');
    req.path = questionAt === -1 ? req.url : req.url.slice(0, questionAt);
    req.query = parseQuery(questionAt === -1 ? '' : req.url.slice(questionAt + 1));
    let index = 0;
    const next = error => {
      if (error) return fail(error);
      while (index < routes.length) {
        const route = routes[index++];
        if (route.method !== req.method) continue;
        const match = route.regex.exec(req.path);
        if (!match) continue;
        req.params = {};
        try { route.keys.forEach((key, i) => { req.params[key] = decodeURIComponent(match[i + 1]); }); } catch (_) { return fail(Object.assign(new Error('網址格式錯誤'), { status: 400 })); }
        try {
          const result = route.handler(req, res, next);
          if (result && typeof result.then === 'function') result.catch(fail);
        } catch (thrown) { fail(thrown); }
        return;
      }
      res.status(404).json({ error: '找不到這個功能' });
    };
    next();
  }

  app.handle = ({ method, url, headers = {}, body, extra = {} }) => new Promise(resolve => {
    const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    const req = { method: String(method).toUpperCase(), url, headers: lower, body: body === undefined || body === null ? {} : body, params: {}, query: {}, get: name => lower[String(name).toLowerCase()], ...extra };
    const out = { status: 200, headers: {} };
    const res = {
      finished: false,
      get headersSent() { return res.finished; },
      status(code) { out.status = code; return res; },
      setHeader(name, value) { out.headers[String(name).toLowerCase()] = String(value); return res; },
      set(name, value) { return res.setHeader(name, value); },
      type(value) { return res.setHeader('content-type', value); },
      json(data) { if (!out.headers['content-type']) out.headers['content-type'] = 'application/json; charset=utf-8'; return res.end(JSON.stringify(data === undefined ? null : data)); },
      send(data) {
        if (data !== null && typeof data === 'object') return res.json(data);
        if (!out.headers['content-type']) out.headers['content-type'] = 'text/html; charset=utf-8';
        return res.end(data === undefined || data === null ? '' : String(data));
      },
      redirect(location) { out.status = 302; out.headers.location = location; return res.end(''); },
      end(data = '') { if (res.finished) return res; res.finished = true; resolve({ status: out.status, headers: out.headers, body: data }); return res; },
    };
    dispatch(req, res);
  });

  return app;
}

module.exports = createRouter;
