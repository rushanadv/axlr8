/**
 * Fails the build when an inline script in a page is not allowed by the Content-Security-Policy in vercel.json:
 * browsers would silently refuse to run it on the live site. Runs after `vite build`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const { headers } = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
const policy = headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value;
for (const page of ['index.html', 'play.html']) {
  const html = fs.readFileSync(`dist/${page}`, 'utf8');
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    const hash = `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`;
    if (policy.includes(hash)) continue;
    console.error(`${page}: an inline script changed. Put this in script-src in vercel.json, in place of the old one: ${hash}`);
    process.exitCode = 1;
  }
}
