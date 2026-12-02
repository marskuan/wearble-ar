// 本機伺服器：電腦用 http://localhost:5173 ；手機（同一個 Wi-Fi）用 https://<電腦IP>:5443
// 用法：node serve.mjs        （第一次會用 Git 內建的 openssl 產生自簽憑證到 cert/）
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HTTP_PORT = +process.env.PORT || 5173, HTTPS_PORT = +process.env.HTTPS_PORT || 5443;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.task': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.css': 'text/css',
};

function handler(req, res) {
  // 自動測試用：把截圖存到 test/（只接受本機 http）
  if (req.method === 'POST' && req.url.startsWith('/__save') && req.socket.localPort === HTTP_PORT) {
    const name = path.basename(new URL(req.url, 'http://x').searchParams.get('name') || 'shot.jpg');
    let body = ''; req.on('data', c => body += c);
    req.on('end', () => {
      fs.mkdirSync(path.join(ROOT, 'test'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'test', name), Buffer.from(body.split(',')[1], 'base64'));
      res.writeHead(200).end('ok');
    });
    return;
  }
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404).end('not found'); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range;
    if (range && /^bytes=/.test(range)) {          // 影片要支援 Range 才能循環播放
      const [a, b] = range.slice(6).split('-');
      const start = +a || 0, end = b ? +b : st.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-cache' });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

const lanIPs = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);

http.createServer(handler).listen(HTTP_PORT, '127.0.0.1', () => console.log(`電腦開：http://localhost:${HTTP_PORT}`));

const certDir = path.join(ROOT, 'cert'), keyF = path.join(certDir, 'key.pem'), crtF = path.join(certDir, 'cert.pem');
if (!fs.existsSync(crtF)) {
  const candidates = ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe', 'C:/Program Files/Git/mingw64/bin/openssl.exe'];
  fs.mkdirSync(certDir, { recursive: true });
  const san = ['DNS:localhost', 'IP:127.0.0.1', ...lanIPs.map(ip => 'IP:' + ip)].join(',');
  for (const exe of candidates) {
    try {
      execFileSync(exe, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825', '-keyout', keyF, '-out', crtF,
        '-subj', '/CN=earcuff-ar-local', '-addext', 'subjectAltName=' + san], { stdio: 'ignore' });
      break;
    } catch { /* 試下一個 */ }
  }
}
if (fs.existsSync(crtF)) {
  https.createServer({ key: fs.readFileSync(keyF), cert: fs.readFileSync(crtF) }, handler)
    .listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log(`手機開（同一個 Wi-Fi）：`);
      for (const ip of lanIPs) console.log(`  https://${ip}:${HTTPS_PORT}`);
      console.log('  第一次會跳「不安全連線」警告：點「進階」→「繼續前往」即可（這是自簽憑證，只在你家網路內）。');
    });
} else {
  console.log('找不到 openssl，手機用的 https 沒開（電腦 localhost 不受影響）。');
}
