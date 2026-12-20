const handler = require('../../server');

module.exports = pathname => event => new Promise(resolve => {
  const qs = event.rawQuery ? '?' + event.rawQuery : '';
  const body = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : (event.body || '');
  const req = {
    method: event.httpMethod,
    url: pathname + qs,
    headers: event.headers || {},
    body
  };
  let statusCode = 200;
  let headers = {};
  const res = {
    writeHead(code, hdrs) { statusCode = code; headers = { ...headers, ...(hdrs || {}) }; },
    end(out = '') { resolve({ statusCode, headers, body: String(out) }); }
  };
  handler(req, res);
});
