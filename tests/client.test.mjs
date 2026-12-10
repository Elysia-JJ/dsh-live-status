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

  assert.deepEqual(mod.inject, ['slots', 'jobs']);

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

test('RC5: compact panel has no attribution or duplicate health block; operational sections remain', async () => {
  const saved = installStubs();
  await import(file + '?footer=' + Date.now());
  const fakeReact = {
    createElement: (type, props, ...children) => ({type, props, children}),
    useState: (v) => [v === false && ++boolCount === 3 ? true : typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: v => ({current:v}), useMemo: fn => fn(),
  };
  let boolCount = 0;
  let component;
  saved.def.factory(() => fakeReact).apply({slots:{inject:(_,fn)=>fn(),register:(_,comp)=>{component=comp;}}});
  const tree=component({sessionId:'test'});
  const json=JSON.stringify(tree);
  for(const text of ['进程','计划','异常','关闭','v'+JSON.parse((await import('node:fs')).readFileSync(new URL('../package.json',import.meta.url),'utf8')).version]) assert.ok(json.includes(text),text);
  for(const text of ['by Elysia-JJ','github.com/Elysia-JJ','GitHub','MIT','运行 / 健康','趣味台词 ·']) assert.ok(!json.includes(text),text);
  const fs=await import('node:fs');
  assert.match(fs.readFileSync(new URL('../LICENSE',import.meta.url),'utf8'),/Copyright \(c\) 2026 Elysia-JJ/);
  assert.match(fs.readFileSync(new URL('../README.md',import.meta.url),'utf8'),/Elysia-JJ/);
});
