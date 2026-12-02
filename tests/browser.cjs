// CHROME_BIN may point to Chrome, Chromium, or Microsoft Edge.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function main() {
    const root = path.resolve(__dirname, '..');
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'iskrclock-test-'));
    try {
        // Use the real page in a disposable origin and keep the run independent of external CDNs.
        const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
        const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8');
        const changelog = await fs.readFile(path.join(root, 'CHANGELOG.md'), 'utf8');
        const version = /^## v([\d.]+) - /m.exec(changelog)?.[1];
        assert.ok(version, 'Missing release heading');
        assert.equal(readme.split(/\r?\n/, 1)[0], '# IskrCLOCK v' + version);
        const logos = [...html.matchAll(/class="logo-version">([^<]+)</g)];
        assert.ok(logos.length >= 2 && logos.every(m => m[1] === 'v' + version), 'Inconsistent interface version');
        const assets = [...html.matchAll(/(?:href|src)="([^":]+\.(?:css|js))([^"]*)"/g)];
        assert.ok(assets.length && assets.every(m => m[2] === '?v=' + version), 'Inconsistent asset version');
        const page = html
            .replace(/<link[^>]+(?:https:\/\/|manifest.webmanifest|icons\/)[^>]*>/g, '')
            .replace(/<script src="https:[^"]+" defer><\/script>/g, '')
            .replace('</body>', '<script src="startup.js"></script></body>')
            .replace('</head>', '<script src="regressions.js" defer></script></head>');
        for (const file of ['app.js', 'media.js', 'iskr-sky.js', 'app.css']) {
            await fs.copyFile(path.join(root, file), path.join(scratch, file));
        }
        for (const test of ['startup.js', 'regressions.js']) {
            await fs.copyFile(path.join(__dirname, test), path.join(scratch, test));
        }
        const entry = path.join(scratch, 'index.html');
        await fs.writeFile(entry, page);
        const browser = spawn(process.env.CHROME_BIN || 'chromium', [
            '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
            '--enable-logging=stderr', '--user-data-dir=' + path.join(scratch, 'profile'), pathToFileURL(entry).href
        ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let timeout;
        const exited = once(browser, 'exit');
        let results;
        try {
            results = await Promise.race([
                new Promise(resolve => {
                    let buffer = '';
                    browser.stderr.setEncoding('utf8').on('data', chunk => {
                        buffer += chunk;
                        const lines = buffer.split('\n');
                        buffer = lines.pop();
                        for (const line of lines) {
                            const match = line.match(/ISKR_TEST_RESULT ([^"\s]+)/);
                            if (match) resolve(JSON.parse(decodeURIComponent(match[1])));
                        }
                    });
                }),
                exited.then(([code]) => { throw new Error('Browser exited early: ' + code); }),
                new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Browser timed out')), 30000); })
            ]);
        } finally {
            clearTimeout(timeout);
            if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
                browser.kill();
                await exited;
            }
        }
        for (const test of results) console.log((test.error ? 'FAIL' : 'PASS') + ' ' + test.name, test.error || '');
        assert.ok(results.length && results.every(test => !test.error), 'Browser regressions failed');
    } finally {
        await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
