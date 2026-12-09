window.__ModuleLoader__.load({
  id: 'dsh-live-status',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // 数据来自宿主暴露的接口，客户端不需要知道任何磁盘路径
    // GET /api/live-status?sid=<会话id>   或   ?sid=_summary
    const API = '/api/live-status';

    function stateUrl(sid) {
      return API + '?sid=' + encodeURIComponent(sid) + '&t=' + Date.now();
    }

    const T = { doing: '进程', plan: '计划', pulse: '心跳', faults: '异常' };

    const C = {
      green: '#22c55e',
      amber: '#f59e0b',
      red: '#ef4444',
      blue: '#3b82f6',
      muted: 'rgba(127,127,127,0.9)',
      panel: 'rgba(24,26,32,0.97)',
      border: 'rgba(127,127,127,0.28)',
      text: '#e8ecf3',
    };

    function sessionIdOf(props) {
      const p = props || {};
      const s = p.sessionId || (p.session && p.session.id) || p.id || p.sessionID;
      return typeof s === 'string' && s.length ? s : '';
    }

    function ageSeconds(ts) {
      if (!ts) return null;
      const n = typeof ts === 'number' ? ts : Date.parse(ts);
      if (!isFinite(n)) return null;
      return Math.max(0, Math.round((Date.now() - n) / 1000));
    }

    function statusOf(data, live) {
      const errs = (data && data.errors) || [];
      const act = (data && data.activity) || {};
      const age = ageSeconds(act.ts);
      // 实时钩子优先：它不受日志落盘延迟影响
      if (live && live.on) {
        if (live.waiting) return { color: C.amber, word: '等你', age };
        if (live.running === false) return { color: C.muted, word: '空闲', age: null };
        if (!(act.state === 'working' || act.state === 'editing')) {
          return { color: C.green, word: '运行中', age };
        }
      }
      // 采集器还在不在线：文件里的 updated 超过 2 分钟没刷新，说明这条数据是冻结的
      const stale = !!(data && data.updated) && Date.now() - data.updated > 120000;
      if (stale) return { color: C.muted, word: '已停更', age, stale: true };
      if (errs.some((e) => e.level === 'error')) return { color: C.red, word: '有错', age };
      if (act.state === 'waiting') return { color: C.amber, word: '等你', age };
      if (act.state === 'idle') return { color: C.muted, word: '空闲', age: null };
      if (act.state === 'thinking') return { color: C.blue, word: '思考', age: ageSeconds(act.thinkStart) };
      if (act.state === 'editing') return { color: C.blue, word: '修改', age };
      if (act.state === 'working') return { color: C.green, word: '工作', age };
      if (age === null) return { color: C.muted, word: '无记录', age };
      if (age > 180) return { color: C.red, word: '停摆', age };
      if (age > 60) return { color: C.amber, word: '迟滞', age };
      if (errs.length) return { color: C.amber, word: '告警', age };
      return { color: C.green, word: '在跑', age };
    }

    function useSessionStatus(sid) {
      const [data, setData] = React.useState(null);
      const [missing, setMissing] = React.useState(false);
      const [, tick] = React.useState(0);

      React.useEffect(() => {
        // 换会话先清空，避免短暂显示上一个会话的数据
        setData(null);
        setMissing(false);
        if (!sid) return undefined;
        let alive = true;
        const load = () => {
          fetch(stateUrl(sid), { credentials: 'same-origin' })
            .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
            .then((t) => {
              if (!alive) return;
              try {
                const parsed = JSON.parse(t);
                if (parsed && parsed.missing) {
                  setMissing(true);
                  return;
                }
                setData(parsed);
                setMissing(false);
              } catch (e) {
                setMissing(true);
              }
            })
            .catch(() => alive && setMissing(true));
        };
        load();
        const a = setInterval(load, 2000);
        const b = setInterval(() => tick((x) => x + 1), 1000);
        return () => {
          alive = false;
          clearInterval(a);
          clearInterval(b);
        };
      }, [sid]);

      return { data, missing };
    }

    function Row(props) {
      return h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'baseline', margin: '2px 0' } },
        h('span', { style: { color: C.muted, fontSize: 11, flex: '0 0 auto', minWidth: 34 } }, props.label),
        h('span', { style: { fontSize: 12, color: props.tone || C.text, wordBreak: 'break-word' } }, props.value),
      );
    }

    function Block(props) {
      return h(
        'div',
        { style: { marginTop: 10 } },
        h(
          'div',
          {
            style: {
              fontSize: 10,
              letterSpacing: '0.12em',
              color: C.muted,
              marginBottom: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            },
          },
          h('span', { style: { opacity: 0.55 } }, props.index),
          h('span', null, props.title),
          props.suffix || null,
        ),
        props.children,
      );
    }

    const STATE_WORD = { thinking: '思考', working: '工作', editing: '修改', stalled: '迟滞', idle: '空闲', waiting: '等你' };

    function useSummary() {
      const [sum, setSum] = React.useState(null);
      React.useEffect(() => {
        let alive = true;
        const load = () => {
          fetch(stateUrl('_summary'), {
            credentials: 'same-origin',
          })
            .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
            .then((t) => {
              if (!alive) return;
              try { setSum(JSON.parse(t)); } catch { /* 忽略 */ }
            })
            .catch(() => {});
        };
        load();
        const a = setInterval(load, 3000);
        return () => { alive = false; clearInterval(a); };
      }, []);
      return sum;
    }

    function StatusChip(props) {
      const sid = sessionIdOf(props);
      const { data, missing } = useSessionStatus(sid);

      // 运行时内存里的实时状态（不受日志落盘延迟影响）；拿不到就退回日志判断
      let liveStatus = null;
      try {
        if (typeof props.useSessionStatus === 'function') {
          const map = props.useSessionStatus((m) => m);
          if (map && typeof map.get === 'function' && sid) liveStatus = map.get(sid) || null;
        }
      } catch {
        liveStatus = null;
      }
      const liveOn = !!(liveStatus && typeof liveStatus.running === 'boolean');
      const liveRunning = liveOn ? liveStatus.running : null;
      const liveWaiting = liveOn ? !!liveStatus.pendingInteraction : null;

      // 正在流式输出：聊天快照里的 partial 已经带正文（不是只有推理）
      let outputting = false;
      try {
        if (typeof props.useChat === 'function') {
          const partial = props.useChat((s) => (s && s.partial ? s.partial : null));
          const blocks = (partial && partial.blocks) || [];
          outputting = blocks.some((b) => b && b.type === 'text' && String(b.text || '').trim().length > 0);
        }
      } catch {
        outputting = false;
      }

      const sum = useSummary();
      const others = ((sum && sum.sessions) || []).filter((s) => s.sid !== sid && s.state !== 'idle');
      const openSession = (() => {
        const p = props || {};
        if (typeof p.open === 'function') return p.open;
        if (p.actions && typeof p.actions.open === 'function') return p.actions.open;
        return null;
      })();
      const [open, setOpen] = React.useState(false);
      const wrapRef = React.useRef(null);
      const runStartRef = React.useRef(0);

      // 真实持续时长：从实时状态变成「运行中」的那一刻开始算
      React.useEffect(() => {
        if (liveOn && liveRunning) {
          if (!runStartRef.current) runStartRef.current = Date.now();
        } else {
          runStartRef.current = 0;
        }
      }, [liveOn, liveRunning]);

      React.useEffect(() => {
        if (!open) return undefined;
        const onDbl = (e) => {
          if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => {
          if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('dblclick', onDbl, true);
        document.addEventListener('keydown', onKey, true);
        return () => {
          document.removeEventListener('dblclick', onDbl, true);
          document.removeEventListener('keydown', onKey, true);
        };
      }, [open]);
      const st = statusOf(missing ? null : data, {
        on: liveOn,
        running: liveRunning,
        waiting: liveWaiting,
      });
      const doing = (data && data.doing) || {};
      const plan = (data && data.plan) || [];
      const act = (data && data.activity) || {};
      const errs = (data && data.errors) || [];
      const acts = (data && data.actions) || [];
      const voice = (data && data.voice) || null;
      const verb = (data && data.verb) || '';
      const liveSecs = runStartRef.current
        ? Math.max(0, Math.round((Date.now() - runStartRef.current) / 1000))
        : null;
      const toolSecs = st.age === null ? 0 : st.age;
      // 正在跑工具时，秒数算这个工具跑了多久；否则算这一轮跑了多久
      const secs =
        act.state === 'working' || act.state === 'editing'
          ? toolSecs
          : liveOn && liveRunning && liveSecs !== null
            ? liveSecs
            : toolSecs;

      // 概览词：实时钩子优先，其次日志推断
      const headWord = liveOn
        ? liveWaiting
          ? '等你'
          : liveRunning
            ? '进行中'
            : '空闲'
        : act.state === 'thinking' || act.state === 'working' || act.state === 'editing'
          ? '进行中'
          : st.stale
            ? '已停更'
            : st.word;
      const headColor = liveOn ? (liveWaiting ? C.amber : liveRunning ? C.green : C.muted) : st.color;

      // 标题只给状态词；「进行」右边给「状态 + 秒数 + 具体动作」，两处不重复
      const waiting = headWord === '等你' || /等你|等确认/.test(verb);
      const badState = !liveOn && (st.word === '迟滞' || st.word === '停摆' || st.word === '告警');

      const suffixText = missing
        ? '无记录'
        : st.stale
          ? '已停更'
          : headWord === '空闲'
            ? '空闲'
            : waiting
              ? '等你 ' + secs + ' 秒'
              : badState
                ? st.word + ' ' + secs + ' 秒'
                : (act.state === 'working' || act.state === 'editing') && verb
                  ? verb + '中 ' + secs + ' 秒'
                  : liveOn && liveRunning && outputting
                    ? '输出中 ' + secs + ' 秒'
                    : act.state === 'thinking'
                      ? '思考中 ' + secs + ' 秒'
                      : '运行中 ' + secs + ' 秒';

      const chipRef = React.useRef(null);
      const dragRef = React.useRef(null);
      const [pos, setPos] = React.useState({ left: 40, top: 60 });

      const clampPos = (left, top) => ({
        left: Math.max(4, Math.min(left, window.innerWidth - 348)),
        top: Math.max(4, Math.min(top, window.innerHeight - 80)),
      });

      const toggleOpen = () => {
        if (open) {
          setOpen(false);
          return;
        }
        // 每次打开都回到默认位置（贴着圆片下方），不记忆上次拖动的位置
        if (chipRef.current) {
          const r = chipRef.current.getBoundingClientRect();
          setPos(clampPos(r.right - 340, r.bottom + 6));
        }
        setOpen(true);
      };

      // 拖动：只能在窗口内，松手后记住位置
      React.useEffect(() => {
        if (!open) return undefined;
        const move = (e) => {
          const d = dragRef.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          d.x = e.clientX;
          d.y = e.clientY;
          setPos((p) => clampPos(p.left + dx, p.top + dy));
        };
        const up = () => {
          dragRef.current = null;
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
        return () => {
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
        };
      }, [open]);

      const chip = h(
        'button',
        {
          ref: chipRef,
          onClick: toggleOpen,
          title: (doing.title || '本会话暂无记录') + (sid ? '  ·  ' + sid.slice(0, 18) : ''),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 24,
            padding: '0 8px',
            borderRadius: 999,
            border: '1px solid ' + C.border,
            background: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: 12,
            fontFamily: 'inherit',
            lineHeight: 1,
          },
        },
        h('span', {
          style: {
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: st.color,
            boxShadow: '0 0 6px ' + st.color,
            flex: '0 0 auto',
          },
        }),
        h('span', { style: { fontWeight: 600 } }, '实况'),
        h('span', { style: { color: C.muted } }, headWord),
        st.age !== null ? h('span', { style: { color: C.muted } }, st.age + 's') : null,
        errs.length ? h('span', { style: { color: C.amber } }, '!' + errs.length) : null,
        others.length ? h('span', { style: { color: C.muted } }, '+' + others.length) : null,
      );

      if (!open) return chip;

      const panel = h(
        'div',
        {
          style: {
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            width: 340,
            maxHeight: '70vh',
            overflow: 'auto',
            zIndex: 2147483000,
            background: C.panel,
            color: C.text,
            border: '1px solid ' + C.border,
            borderRadius: 10,
            boxShadow: '0 12px 32px rgba(0,0,0,0.35)',
            padding: '12px 14px 14px',
            fontSize: 12,
            lineHeight: 1.6,
          },
        },
        h(
          'div',
          {
            onMouseDown: (e) => {
              if (e.target && e.target.closest && e.target.closest('button')) return;
              dragRef.current = { x: e.clientX, y: e.clientY };
              e.preventDefault();
            },
            title: '按住这里可以拖动',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginBottom: 2,
              cursor: 'move',
              userSelect: 'none',
            },
          },
          h('span', { style: { fontWeight: 600, fontSize: 13 } }, '实况'),
          h('span', { style: { color: headColor, fontSize: 11 } }, headWord),
          liveOn && liveRunning && liveSecs !== null
            ? h('span', { style: { color: headColor, fontSize: 11 } }, liveSecs + ' 秒')
            : null,
          liveOn
            ? h(
                'span',
                {
                  style: {
                    fontSize: 9,
                    color: C.muted,
                    border: '1px solid ' + C.border,
                    borderRadius: 4,
                    padding: '0 3px',
                    lineHeight: '14px',
                  },
                  title: '来自运行时内存的实时状态',
                },
                '实时',
              )
            : null,
          h(
            'span',
            { style: { marginLeft: 'auto', color: C.muted, fontSize: 11 } },
            sid ? '本会话' : '无会话',
          ),
          h(
            'button',
            {
              onClick: () => setOpen(false),
              title: '关闭',
              'aria-label': '关闭',
              style: {
                border: 'none',
                background: 'transparent',
                color: C.muted,
                cursor: 'pointer',
                fontSize: 15,
                lineHeight: 1,
                padding: '0 2px',
                fontFamily: 'inherit',
              },
            },
            '✕',
          ),
        ),
        h(
          Block,
          {
            index: '1',
            title: T.doing,
            suffix: h(
              'span',
              {
                style: {
                  color: headColor,
                  marginLeft: 8,
                  fontWeight: 500,
                  fontSize: 12.5,
                  letterSpacing: 0,
                },
              },
              suffixText,
            ),
          },
          act.state === 'thinking' || act.state === 'idle' || missing
            ? null
            : h(
                'div',
                { style: { fontWeight: 600 } },
                doing.detail || doing.title || '-',
              ),
          voice
            ? h(
                'div',
                {
                  style: {
                    marginTop: 5,
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: voice.source === 'me' ? C.text : C.muted,
                    fontStyle: voice.source === 'me' ? 'normal' : 'italic',
                  },
                },
                '「' + voice.text + '」',
              )
            : null,
        ),
        h(
          Block,
          { index: '2', title: T.plan },
          plan.length
            ? h(
                'div',
                null,
                plan.map((p, i) =>
                  h(
                    'div',
                    { key: i, style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                    h(
                      'span',
                      {
                        style: {
                          flex: '0 0 auto',
                          color: p.state === 'done' ? C.green : p.state === 'doing' ? C.blue : C.muted,
                        },
                      },
                      p.state === 'done' ? '✓' : p.state === 'doing' ? '▶' : '·',
                    ),
                    h('span', { style: { fontWeight: p.state === 'doing' ? 600 : 400 } }, p.title),
                  ),
                ),
              )
            : h('div', { style: { color: C.muted } }, '本轮未列步骤'),
        ),
        h(
          Block,
          { index: '3', title: T.faults },
          errs.length
            ? h(
                'div',
                null,
                errs.slice(0, 3).map((e, i) =>
                  h(
                    'div',
                    {
                      key: i,
                      style: {
                        fontSize: 11,
                        color: e.level === 'error' ? C.red : e.level === 'warn' ? C.amber : C.muted,
                      },
                    },
                    (e.time ? '[' + e.time + '] ' : '') + (e.tool ? e.tool + ' · ' : '') + e.text,
                  ),
                ),
              )
            : h('div', { style: { color: C.green } }, '无'),
        ),
        acts.length
          ? h(
              'div',
              { style: { marginTop: 10 } },
              h('div', { style: { fontSize: 10, letterSpacing: '0.12em', color: C.muted, marginBottom: 4 } }, '最近动作'),
              acts.map((a, i) =>
                h(
                  'div',
                  { key: i, style: { fontSize: 11, color: C.text, opacity: 0.85, marginBottom: 2 } },
                  (a.time ? a.time + '  ' : '') + (a.verb || a.tool) + (a.arg ? ' · ' + a.arg : ''),
                ),
              ),
            )
          : null,
        others.length
          ? h(
              Block,
              { index: '4', title: '其他会话' },
              others.slice(0, 4).map((s, i) =>
                h(
                  'div',
                  {
                    key: i,
                    onClick: openSession ? () => { try { openSession(s.sid); setOpen(false); } catch { /* 忽略 */ } } : undefined,
                    style: {
                      fontSize: 11,
                      padding: '2px 0',
                      cursor: openSession ? 'pointer' : 'default',
                    },
                  },
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                    h(
                      'span',
                      { style: { color: s.state === 'thinking' ? C.blue : s.state === 'stalled' ? C.amber : C.green, flex: '0 0 auto' } },
                      STATE_WORD[s.state] || s.state,
                    ),
                    h('span', { style: { opacity: 0.9, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.title),
                    h('span', { style: { color: C.muted, flex: '0 0 auto', marginLeft: 'auto' } }, s.age + 's'),
                  ),
                  s.detail
                    ? h('div', { style: { color: C.muted, paddingLeft: 30, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.detail)
                    : null,
                ),
              ),
            )
          : null,
        h(
          'div',
          {
            style: {
              marginTop: 10,
              paddingTop: 6,
              borderTop: '1px solid ' + C.border,
              fontSize: 10,
              color: C.muted,
              display: 'flex',
              gap: 6,
              alignItems: 'baseline',
            },
          },
          h('span', null, '实况 · by Elysia-JJ'),
          h(
            'a',
            {
              href: 'https://github.com/Elysia-JJ/dsh-live-status',
              target: '_blank',
              rel: 'noreferrer',
              style: { color: C.muted, textDecoration: 'underline' },
            },
            'GitHub',
          ),
          h('span', { style: { marginLeft: 'auto' } }, 'MIT'),
        ),
      );

      return h('span', { ref: wrapRef, style: { display: 'inline-flex' } }, chip, panel);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            { name: 'conversation.session.header.utilities', id: 'live-status', order: 0 },
            StatusChip,
          ),
        );
      },
    };
  },
});
