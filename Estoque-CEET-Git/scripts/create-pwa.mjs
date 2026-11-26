import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const root = path.resolve("dist");
const files = fs
  .readdirSync(path.join(root, "assets"))
  .filter((f) => /\.(js|css)$/.test(f))
  .map((f) => "/assets/" + f);
const hash = crypto.createHash("sha256");
hash.update(files.join("|"));
for (const extra of ["index.html", "manifest.webmanifest", "favicon.svg"]) {
  const extraPath = path.join(root, extra);
  if (fs.existsSync(extraPath)) hash.update(fs.readFileSync(extraPath));
}
const version = hash.digest("hex").slice(0, 12);
fs.writeFileSync(
  path.join(root, "sw.js"),
  `const CACHE='ceet-shell-${version}';
const SHELL=['/','/index.html','/favicon.svg','/manifest.webmanifest',${files.map(JSON.stringify).join(",")}];
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)));self.skipWaiting();});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('ceet-shell-')&&k!==CACHE).map(k=>caches.delete(k)))));self.clients.claim();});
self.addEventListener('message',event=>{if(event.data?.type==='CLEAR_PRIVATE_CACHE')event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('ceet-')).map(k=>caches.delete(k)))));});
self.addEventListener('fetch',event=>{
 const url=new URL(event.request.url);
 if(url.origin!==self.location.origin||url.pathname.startsWith('/api/')||event.request.method!=='GET')return;
 if(event.request.mode==='navigate'){event.respondWith(fetch(event.request).catch(()=>caches.match('/index.html')));return;}
 if(SHELL.includes(url.pathname))event.respondWith(caches.match(event.request).then(cached=>cached||fetch(event.request)));
});`,
);
console.log(
  "Aplicativo instalável gerado; consultas e gravações exigem conexão.",
);
