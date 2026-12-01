const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const qr = require('qrcode');
const manifest = require('./manifest.json');

const commonHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
};

function send(request, response, status, mime, body, extra = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, { ...commonHeaders, 'Content-Type': mime,
    'Content-Length': bytes.length, ...extra });
  response.end(request.method === 'HEAD' ? undefined : bytes);
}

// Zepp can probe or resume a download with a single HTTP byte range.
function sendPackage(request, response, bytes) {
  const size = bytes.length;
  const etag = '"' + crypto.createHash('sha256').update(bytes).digest('hex') + '"';
  const headers = {'Accept-Ranges': 'bytes', ETag: etag};
  const range = request.headers.range;
  const ifRange = request.headers['if-range'];
  if (!range || (ifRange && ifRange !== etag)) {
    return send(request, response, 200, 'application/octet-stream', bytes, headers);
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) {
    // Ignore unsupported units or multi-range requests, as a static server may.
    return send(request, response, 200, 'application/octet-stream', bytes, headers);
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return send(request, response, 416, 'application/octet-stream', Buffer.alloc(0),
      {...headers, 'Content-Range': 'bytes */' + size});
  }
  return send(request, response, 206, 'application/octet-stream', bytes.subarray(start, end + 1),
    {...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + size});
}

function validKey(entry, secret) {
  const key = Buffer.from(secret, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== secret) return null;
  const digest = crypto.createHash('sha256').update(key).digest();
  return crypto.timingSafeEqual(digest, Buffer.from(entry.keyHash,'hex')) ? key : null;
}

function openPackage(model, key) {
  const sealed = fs.readFileSync(path.join(__dirname, model + '.enc'));
  const decoder = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(0,12));
  decoder.setAuthTag(sealed.subarray(12,28));
  decoder.setAAD(Buffer.from(model));
  return Buffer.concat([decoder.update(sealed.subarray(28)), decoder.final()]);
}

function card(owner, model) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${owner} · ${model} install</title><style>
*{box-sizing:border-box}body{margin:0;background:#101825;color:#f7f9fd;font:18px/1.5 system-ui,sans-serif}
main{max-width:28rem;margin:0 auto;padding:clamp(22px,7vw,48px) 20px}h1{margin:0;color:#ffe9ae;line-height:1.15}p{margin:.7em 0}
img{display:block;width:min(100%,360px);height:auto;margin:1.2em 0;border-radius:8px}
a{color:#d2e9ff;text-underline-offset:4px}</style>
<main><h1>${owner}<br>${model}</h1><p>Mike Tyson’s Punch-Out!! · Watch face 0.1.1</p>
<img src="qr.png" width="432" height="432" alt="Zepp install QR for ${model}">
<p>Save this QR to Photos. In Zepp, open <strong>Developer Mode → Watch Face → Scan</strong> and select the saved picture. You can also scan it from another screen.</p>
<p><a href="qr.png">Open just the QR image</a></p></main></html>`;
}

const labels = {bip6:['Mr. Connell','Amazfit Bip 6'],bipmax:['Mr. Kincaid','Amazfit Bip Max']};
async function route(request,response) {
  if (!['GET','HEAD'].includes(request.method)) return send(request,response,405,'text/plain','Method not allowed', {Allow:'GET, HEAD'});
  if (request.url === '/' || request.url === '/health') return send(request,response,200,'text/plain','Open your personal watch install link.');
  const pathname = request.url.split('?', 1)[0];
  const match = /^\/i\/(bip6|bipmax)\/([A-Za-z0-9_-]{43})\/(card|qr\.png|comparison\.png|comparison\.zpk|face(?:-0\.1\.1)?\.zpk)$/.exec(pathname);
  if (!match) return send(request,response,404,'text/plain','Link unavailable.');
  const [,model,token,file] = match;
  const key = validKey(manifest[model],token);
  if (!key) return send(request,response,404,'text/plain','Link unavailable.');
  if (file === 'card') return send(request,response,200,'text/html; charset=utf-8',card(...labels[model]),{'Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"});
  const comparison = file.startsWith('comparison.');
  if (comparison && model !== 'bip6') return send(request,response,404,'text/plain','Link unavailable.');
  if (file === 'qr.png' || file === 'comparison.png') {
    const host = process.env.RENDER_EXTERNAL_HOSTNAME || 'localhost';
    const uri = 'zpkd1://' + host + '/i/' + model + '/' + token + (comparison ? '/comparison.zpk' : '/face-0.1.1.zpk');
    const png = await qr.toBuffer(uri,{width:432,margin:4,errorCorrectionLevel:'M'});
    return send(request,response,200,'image/png',png);
  }
  response.once('finish', () => {
    console.info('watch-download', model, comparison ? 'comparison-1.2.1' : 'nes-0.1.1', request.method, response.statusCode);
  });
  const bytes = comparison ? fs.readFileSync(path.join(__dirname, '..', 'punch-out-corner-bip6-v1.2.1.zpk')) : openPackage(model,key);
  return sendPackage(request, response, bytes);
}

const server = http.createServer((req,res)=>route(req,res).catch(()=>{
  if (!res.headersSent) send(req,res,500,'text/plain','Download unavailable.');
  else res.destroy();
}));
if (require.main === module) server.listen(Number(process.env.PORT || 3000),'0.0.0.0');
module.exports = server;
