import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 用最小的浏览器桩，验证客户端模块能在"没有 DOM"的环境里完成注册
const file = pathToFileURL(path.join(import.meta.dirname, '..', 'client.js')).href;

function installStubs() {
  const saved = { def: null };
  globalThis.window = {
    __ModuleLoader__: { load: (def) => { saved.def = def; } },
    matchMedia: () => ({ matches: false }),
    innerWidth: 1280,
    innerHeight: 900,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = { body: {} };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  return saved;
}

test('客户端模块：能注册到插槽且不抛错', async () => {
  const saved = installStubs();
  await import(file + '?t=' + Date.now());

  assert.ok(saved.def, '应该调用 window.__ModuleLoader__.load');

  const pkg = JSON.parse(
    (await import('node:fs')).readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'),
  );
  assert.equal(saved.def.id, pkg.name, '模块 id 必须与 package.json 的包名一致');

  const fakeReact = {
    createElement: (...args) => ({ __el: args }),
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn(),
  };

  const mod = saved.def.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error('unexpected require: ' + name);
  });

  assert.deepEqual(mod.inject, ['slots']);

  const registrations = [];
  const ctx = {
    slots: {
      inject: (name, fn) => { registrations.push(name); fn(); },
      register: (opt, comp) => { registrations.push(opt.name + '/' + opt.id); return comp; },
    },
  };
  mod.apply(ctx);

  assert.ok(registrations.includes('conversation.session.header.utilities'));
  assert.ok(
    registrations.includes('conversation.session.header.utilities/live-status'),
    '必须注册到会话标题栏插槽',
  );
});

test('客户端模块：浅色回退不依赖宿主变量', async () => {
  const saved = installStubs();
  // 模拟系统偏好浅色
  globalThis.window.matchMedia = (q) => ({ matches: q.includes('light') });
  await import(file + '?t=' + Date.now() + 'b');

  const fakeReact = { createElement: () => null, useState: (v) => [v, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const mod = saved.def.factory(() => fakeReact);
  assert.ok(mod, '即使宿主没有主题变量也要能加载');
});
