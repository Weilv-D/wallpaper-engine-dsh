/**
 * Optional real Chromium smoke test. Set CHROME_BIN and put ffmpeg on PATH.
 * Uses a temporary profile and two generated wallpapers, never the user's library.
 * Set REACT_UMD_DIR to exercise the picker with React 18 UMD builds.
 * Cordis and (by default) the settings renderer are stubbed. Media, network, sandbox,
 * CSS, lifecycle events and the plugin's HTTP registrar run unchanged.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createRouteRegistrar } from '../lib/index.js';

async function inPage() {
  const passed = [];
  const wait = async (name, predicate) => {
    const deadline = performance.now() + 6000;
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(name);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    passed.push(name);
  };
  const report = error => fetch('/result', { method: 'POST', body: JSON.stringify({ passed, error }) });
  try {
    const cleanups = [], buttons = [];
    let render, reactRoot;
    const react = {
      useState: value => [value, () => {}],
      useEffect() {},
      createElement(type, props, ...children) {
        if (typeof type === 'function') return type(props || {});
        if (type === 'button') buttons.push({ ...props, text: children[0] });
        return { type, props, children };
      },
    };
    const click = name => {
      if (reactRoot) {
        const choices = [...document.querySelectorAll('button:not(:disabled)')];
        const button = choices.find(b => b.title.startsWith(name + '(')) ??
          choices.find(b => b.textContent === name);
        if (!button) throw new Error('Unavailable: ' + name);
        ReactDOM.flushSync(() => button.click());
        return;
      }
      buttons.length = 0;
      render();
      const button = buttons.find(b => b.title?.startsWith(name + '(')) ?? buttons.find(b => b.text === name);
      if (!button || button.disabled) throw new Error('Unavailable: ' + name);
      button.onClick();
    };
    localStorage.setItem('wallpaper-engine-dsh:selection', JSON.stringify({ id: 'clip', lang: 'en' }));
    const plugin = window.bundle.factory(() => window.React || react);
    plugin.apply({
      slots: {
        inject: (_, run) => run(),
        register: (opts, fn) => { if (opts.name === 'settings.section') render = fn; },
      },
      effect(fn) { const off = fn(); if (off) cleanups.push(off); },
    });
    const layer = () => document.getElementById('wallpaper-engine-dsh-layer');
    await wait('video decodes and advances', () => layer()?.querySelector('video')?.currentTime > 0.3);
    const video = layer().querySelector('video');
    const original = video.src;
    const composer = document.querySelector('[data-composer-card]');
    await wait('glass paints highlights, edge and backdrop', () => {
      const style = getComputedStyle(composer);
      return style.backgroundImage.includes('radial-gradient') &&
        style.boxShadow !== 'none' && style.backdropFilter !== 'none';
    });
    await wait('edge light is masked and cannot intercept input', () => {
      const edge = getComputedStyle(composer, '::before');
      return edge.maskComposite.includes('exclude') && edge.pointerEvents === 'none';
    });
    const menu = document.createElement('div');
    menu.style.cssText = 'width:281px;height:117px;border-radius:17px';
    menu.setAttribute('data-menu-material', '');
    document.body.append(menu);
    await wait('odd-sized menu acquires a lens', () =>
      menu.style.getPropertyValue('--webg-lens-chain').includes('url(#webg-lens-'));
    const map = new Image();
    map.src = menu.__webgLens.image.getAttribute('href');
    await map.decode();
    const canvas = document.createElement('canvas');
    canvas.width = map.width;
    canvas.height = map.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(map, 0, 0);
    const pixels = ctx.getImageData(0, 0, map.width, map.height).data;
    const channel = (x, y, c) => pixels[(y * map.width + x) * 4 + c];
    const mx = Math.floor(map.width / 2), my = Math.floor(map.height / 2);
    if (channel(mx, my, 0) !== 128 || channel(mx, my, 1) !== 128 ||
        channel(6, my, 0) <= channel(12, my, 0) || channel(12, my, 0) <= 128)
      throw new Error('lens must decay from the rim to a neutral centre');
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (channel(x, y, 0) + channel(map.width - x - 1, y, 0) !== 256 ||
            channel(x, y, 1) + channel(x, map.height - y - 1, 1) !== 256)
          throw new Error('asymmetric refraction at ' + x + ',' + y);
      }
    }
    passed.push('decoded lens PNG has mirrored edges, inward decay and neutral centre');
    menu.removeAttribute('data-menu-material');
    await wait('connected former menu drops both lens variables', () =>
      !menu.style.getPropertyValue('--webg-lens-chain') && !menu.style.getPropertyValue('--dsw-menu-backdrop-filter'));
    menu.remove();
    if (window.ReactDOM) {
      const panel = document.querySelector('main');
      reactRoot = ReactDOM.createRoot(panel);
      ReactDOM.flushSync(() => reactRoot.render(render()));
      const cards = () => panel.querySelectorAll('.webg-card');
      await wait('React picker bounds the initial 82-item grid to 36 cards', () => cards().length === 36 &&
        panel.querySelector('.webg-now-info strong')?.textContent === 'Clip');
      for (const width of [320, 480, 640, 900]) {
        panel.style.width = width + 'px';
        const edge = panel.getBoundingClientRect().right;
        if (panel.scrollWidth > width) {
          const outside = [...panel.querySelectorAll('*')].filter(n => n.getBoundingClientRect().right > edge + 0.5);
          throw new Error('width ' + width + ': ' + panel.scrollWidth + ' ' + outside.slice(0, 8).map(n => n.className || n.tagName));
        }
        await wait('picker fits ' + width + 'px', () => panel.scrollWidth <= width);
      }
      const grid = panel.querySelector('.webg-grid');
      await wait('gallery uses a scrollable grid with 16:9 tiles', () =>
        getComputedStyle(grid).display === 'grid' && grid.scrollHeight > grid.clientHeight &&
        Math.abs(cards()[0].offsetWidth / cards()[0].offsetHeight - 16 / 9) < 0.04);
      grid.scrollTop = grid.scrollHeight;
      await wait('scroll loads another 36 cards', () => cards().length === 72);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      if (cards().length !== 72) throw new Error('unrequested extra page');
      const search = panel.querySelector('input[type=search]');
      const changeSearch = text => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, text);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      };
      changeSearch('extra-79');
      await wait('search finds a wallpaper beyond the rendered page', () => cards().length === 1 && cards()[0].title.includes('extra-79'));
      changeSearch('');
      await wait('clearing search resets pagination', () => cards().length === 36);
      const filter = [...panel.querySelectorAll('.webg-segments button')].find(b => b.textContent === 'Video');
      ReactDOM.flushSync(() => filter.click());
      await wait('type filter keeps playing video mounted', () =>
        cards().length === 1 && cards()[0].title.startsWith('Clip(') && layer().querySelector('video') === video);
      click('All');
      let writes = 0;
      const originalSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function(...args) { writes++; return originalSet.apply(this, args); };
      const slider = panel.querySelector('input[type=range]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const originalGrid = panel.querySelector('.webg-grid');
      let gridUpdates = 0;
      const watch = new MutationObserver(() => gridUpdates++);
      watch.observe(originalGrid, { subtree: true, attributes: true, childList: true });
      for (let i = 1; i <= 12; i++) {
        setValue.call(slider, String(i));
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(requestAnimationFrame);
      }
      await wait('slider commits final value', () =>
        JSON.parse(localStorage.getItem('wallpaper-engine-dsh:selection')).wallpaperBlur === 12);
      watch.disconnect();
      Storage.prototype.setItem = originalSet;
      if (writes !== 1 || gridUpdates || panel.querySelector('.webg-grid') !== originalGrid)
        throw new Error('drag: writes=' + writes + ', grid mutations=' + gridUpdates);
      passed.push('12 input frames: one storage write, no grid mutations');
    }
    const bar = document.querySelector('._pageBar');
    const paint = () => getComputedStyle(bar, '::before').backgroundColor;
    const clear = 'rgba(0, 0, 0, 0)';
    await wait('resting plugin bar reveals wallpaper', () =>
      paint() === clear && getComputedStyle(bar, '::before').backdropFilter === 'none');
    bar.setAttribute('data-scrolled', '');
    await wait('scroll adds glass behind the title', () =>
      paint() !== clear && getComputedStyle(bar, '::before').backdropFilter !== 'none');
    bar.setAttribute('data-compact', '');
    bar.removeAttribute('data-scrolled');
    await wait('compact title stays readable', () => paint() !== clear);
    bar.removeAttribute('data-compact');
    await wait('returning to the top clears glass', () => paint() === clear && !bar.children.length);
    await wait('review and trajectory rows cover scrolled text without per-row blur', () =>
      document.querySelectorAll('[data-test-row]').length === 3 && [...document.querySelectorAll('[data-test-row]')].every(row =>
        getComputedStyle(row).backgroundColor !== clear && getComputedStyle(row).backdropFilter === 'none'));
    await wait('toolbars share one video', () => document.querySelectorAll('video').length === 1);
    const theme = document.createElement('style');
    theme.textContent = 'body[data-ds-dark-theme]{--dsw-alias-bg-base:#111;--dsw-specific-sidebar-fill:#222}';
    document.head.appendChild(theme);
    await wait('late dark theme stays transparent', () =>
      getComputedStyle(document.querySelector('main')).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(layer()).opacity === '1');
    await wait('theme loaded after the plugin leaves the resting header clear', () => paint() === clear);
    click('Pause');
    await wait('manual pause', () => video.paused);
    const at = video.currentTime;
    click('Refresh');
    await wait('refresh preserves paused position', () => video.src !== original && video.readyState >= 2 &&
      video.paused && Math.abs(video.currentTime - at) < 0.15);
    await wait('refresh keeps one decoder', () => document.querySelectorAll('video').length === 1);
    click('Play');
    await wait('resume after refresh', () => video.currentTime > at + 0.1);
    let storage = false;
    addEventListener('message', e => {
      if (e.source === layer()?.querySelector('iframe')?.contentWindow &&
          e.origin === 'null' && e.data === 'isolated') storage = true;
    });
    if (reactRoot) {
      const field = document.querySelector('input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Web');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await wait('web item available', () => !!document.querySelector('[title^="Web("]'));
    }
    click('Web');
    await wait('opaque iframe storage', () => storage && !localStorage.getItem('fixture'));
    await wait('faded video released', () => !video.isConnected && !video.hasAttribute('src'));
    if (reactRoot) {
      const field = document.querySelector('input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Clip');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await wait('clip available', () => !!document.querySelector('[title^="Clip("]'));
    }
    click('Clip');
    await wait('switch back to video', () => layer()?.querySelector('video')?.currentTime > 0.1);
    const last = layer().querySelector('video');
    reactRoot?.unmount();
    for (const off of cleanups.reverse()) off();
    await wait('unload releases media and theme', () => !last.hasAttribute('src') &&
      !document.querySelector('.webg-layer, .webg-scrim, .webg-header-window, [data-webg-wallpaper]'));
    await report(null);
  } catch (e) { await report(String(e)); }
}

const root = mkdtempSync(join(tmpdir(), 'webg-browser-'));
const routes = [];
const dispose = createRouteRegistrar({
  register(route) { routes.push(route); return () => {}; },
}, { discover: async () => ({ installDir: root, libraryRoots: [] }) });
let browser, server, timer;
try {
  const fixture = (id, title, type, file) => {
    const folder = join(root, 'projects', 'defaultprojects', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'project.json'), JSON.stringify({ title, type, file }));
    return join(folder, file);
  };
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24',
    '-t', '5', '-c:v', 'libx264', '-movflags', '+faststart', fixture('clip', 'Clip', 'video', 'a.mp4')]);
  writeFileSync(fixture('web', 'Web', 'web', 'index.html'),
    '<!doctype html><script>localStorage.setItem("fixture","ok");if(localStorage.getItem("fixture")==="ok")parent.postMessage("isolated","*")</script>');
  const client = readFileSync(new URL('../lib/client.js', import.meta.url));
  const umd = process.env.REACT_UMD_DIR;
  if (umd) {
    for (let i = 0; i < 80; i++) {
      writeFileSync(fixture('extra-' + i, 'extra-' + i, 'web', 'index.html'), '<!doctype html>');
    }
  }
  const scripts = new Map([['/client.js', client]]);
  if (umd) {
    for (const name of ['react', 'react-dom']) {
      scripts.set('/' + name + '.js', readFileSync(join(umd, name + '.production.min.js')));
    }
  }
  const done = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('browser timeout')), 35000);
    server = createServer((req, res) => {
      const path = req.url.split('?')[0];
      if (path === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!doctype html><body data-ds-dark-theme><main style="background:var(--dsw-alias-bg-base)"></main>
          <style>[data-plugin-bar]::before{content:"";display:block;height:64px}</style><div class="_pageBar" data-plugin-bar data-natural></div>
          <div data-forge-changes><div class="demo_fileHeader" data-forge-file-writes data-test-row></div></div>
          <div data-trajectory-scroll><section data-turn><div class="demo_root" data-test-row></div></section></div>
          <div class="demo_editorFooterSticky" data-test-row></div>
          <div data-composer-card style="position:relative;border-radius:22px;width:360px;height:80px"></div>
          ${umd ? '<script src="/react.js"></script><script src="/react-dom.js"></script>' : ''}
          <script>window.__ModuleLoader__={load:b=>window.bundle=b}</script>
          <script src="/client.js"></script><script>(${inPage})()</script>`);
      } else if (scripts.has(path)) {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(scripts.get(path));
      } else if (path === '/result' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => { res.end(); resolve(body); });
      } else {
        const route = routes.find(r => r.kind === 'exact' ? r.path === path : path.startsWith(r.path + '/'));
        if (route) route.handler(req, res);
        else res.writeHead(404).end();
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      browser = spawn(process.env.CHROME_BIN || 'google-chrome',
        ['--headless', '--no-first-run', '--disable-background-networking',
          '--user-data-dir=' + join(root, 'profile'), 'http://127.0.0.1:' + server.address().port],
        { windowsHide: true, stdio: 'ignore' });
      browser.on('error', reject);
      browser.on('exit', () => reject(new Error('browser closed before completion')));
    });
  });
  const { passed, error } = JSON.parse(await done);
  for (const name of passed) console.log('PASS', name);
  if (error) throw new Error(error);
} finally {
  clearTimeout(timer);
  dispose();
  server?.close();
  server?.closeAllConnections();
  if (browser?.pid && browser.exitCode === null && !browser.signalCode) {
    const stopped = once(browser, 'exit');
    browser.kill();
    await stopped;
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 8 });
}
