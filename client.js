window.__ModuleLoader__.load({
  id: 'dsh-freecode',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    const API = {
      status: '/freecode/ui/status',
      sync: '/freecode/ui/sync',
      launch: '/freecode/ui/desktop/launch',
    };

    async function request(url, method) {
      const response = await fetch(url, {
        method: method || 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      let data = null;
      try {
        data = await response.json();
      } catch {}
      if (!response.ok || !data || data.ok === false) {
        const error = new Error((data && data.error && data.error.message) || `HTTP ${response.status}`);
        error.code = data && data.error && data.error.code;
        error.view = data;
        throw error;
      }
      return data;
    }

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '760px', padding: '4px 0', fontSize: '14px', lineHeight: 1.55 },
      title: { fontSize: '18px', fontWeight: 600, margin: 0 },
      muted: { opacity: 0.72, margin: 0 },
      card: { border: '1px solid rgba(127,127,127,0.28)', borderRadius: '12px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' },
      row: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' },
      button: { appearance: 'none', border: '1px solid rgba(127,127,127,0.35)', borderRadius: '8px', padding: '6px 12px', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '13px', lineHeight: 1.4 },
      primary: { appearance: 'none', border: '1px solid transparent', borderRadius: '8px', padding: '6px 14px', background: '#3b82f6', color: '#fff', cursor: 'pointer', fontSize: '13px', fontWeight: 600, lineHeight: 1.4 },
      chips: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
      chip: { border: '1px solid rgba(127,127,127,0.3)', borderRadius: '999px', padding: '2px 10px', fontSize: '12px' },
      error: { color: '#dc2626', margin: 0, fontSize: '13px', whiteSpace: 'pre-wrap' },
      ok: { color: '#16a34a', margin: 0, fontSize: '13px' },
      code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12px', padding: '1px 5px', borderRadius: '5px', background: 'rgba(127,127,127,0.16)' },
    };

    function FreecodeSection() {
      const [view, setView] = useState(null);
      const [busy, setBusy] = useState(null);
      const [error, setError] = useState(null);
      const [notice, setNotice] = useState(null);

      const applyView = useCallback((data) => {
        if (data && typeof data === 'object') setView(data);
      }, []);

      const load = useCallback(async () => {
        try {
          const data = await request(API.status);
          applyView(data);
        } catch (e) {
          if (e.view) applyView(e.view);
          setError(e.message || String(e));
        }
      }, [applyView]);

      useEffect(() => {
        load();
        const timer = setInterval(load, 2500);
        return () => clearInterval(timer);
      }, [load]);

      const run = useCallback(
        async (action, label, after) => {
          if (busy) return;
          setBusy(label);
          setError(null);
          setNotice(null);
          try {
            const data = await request(action, 'POST');
            applyView(data);
            if (after) after(data);
          } catch (e) {
            if (e.view) applyView(e.view);
            setError(e.message || String(e));
          } finally {
            setBusy(null);
          }
        },
        [busy, applyView],
      );

      const onSync = useCallback(async () => {
        await run(API.sync, 'sync');
        setNotice('已刷新 Freecode Desktop 状态与模型列表');
      }, [run]);

      const onLaunch = useCallback(async () => {
        await run(API.launch, 'launch', (data) => {
          if (data.launched) setNotice('已启动 Freecode Desktop。请在弹出的窗口中点击 Sign in 完成登录；登录后本页会自动连接并添加模型。');
          else if (data.alreadyConnected) setNotice('Freecode Desktop 已连接');
          else setNotice(null);
        });
      }, [run]);

      const desktop = view && view.desktop;
      const connected = !!(desktop && desktop.connected);
      const models = (view && view.models) || [];
      const account = desktop && desktop.account;
      const exe = view && view.desktopExe;

      return h(
        'div',
        { style: styles.wrap },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('h2', { style: styles.title }, 'Freecode 免费模型'),
          h('p', { style: styles.muted }, '免费模型通过官方 Freecode Desktop 的本地推理服务提供。插件会自动发现已登录的桌面端，读取账号和可用模型，并把它们加入模型选择器。'),
        ),
        h(
          'div',
          { style: styles.card },
          view === null
            ? h('p', { style: styles.muted }, '正在读取状态…')
            : connected
              ? h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                    h('div', { style: { fontWeight: 600 } }, `已连接 Freecode Desktop：${(account && (account.name || account.email)) || 'freecode 账号'}`),
                    account && account.email ? h('div', { style: styles.muted }, account.email) : null,
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('div', { style: styles.muted }, `已自动添加 ${models.length} 个模型到模型选择器（提供商：${(view && view.providerId) || 'freecode'}）：`),
                    h('div', { style: styles.chips }, models.map((m) => h('span', { key: m.id, style: styles.chip, title: m.id }, m.label || m.id))),
                  ),
                  h(
                    'div',
                    { style: styles.row },
                    h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: onSync }, busy === 'sync' ? '同步中…' : '同步模型'),
                    h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: load }, '刷新状态'),
                  ),
                )
              : h(
                  React.Fragment,
                  null,
                  h('div', { style: { fontWeight: 600 } }, '未检测到已登录的 Freecode Desktop'),
                  h(
                    'p',
                    { style: { ...styles.muted, margin: 0 } },
                    '请先启动 Freecode Desktop 并点击窗口里的 Sign in（会在浏览器打开 freecode 登录页，登录后自动回到应用）。本页每 2.5 秒自动检测，连接成功后会立即把免费模型加入模型选择器。',
                  ),
                  h(
                    'div',
                    { style: styles.row },
                    h('button', { type: 'button', style: styles.primary, disabled: !!busy, onClick: onLaunch }, busy === 'launch' ? '正在启动…' : '启动 Freecode Desktop'),
                    h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: onSync }, busy === 'sync' ? '检测中…' : '我已登录，立即检测'),
                  ),
                  h(
                    'p',
                    { style: { ...styles.muted, fontSize: '12px', margin: 0 } },
                    exe
                      ? h(React.Fragment, null, '已找到 Freecode Desktop：', h('span', { style: styles.code }, exe))
                      : '未找到 Freecode Desktop。请从 freecode.sh/download 安装，或在插件配置里设置 desktopExe 路径。',
                  ),
                ),
        ),
        error ? h('p', { style: styles.error }, error) : null,
        notice ? h('p', { style: styles.ok }, notice) : null,
        h('p', { style: { ...styles.muted, fontSize: '12px' } }, '推理请求经本机回环网关转发到 Freecode Desktop 的本地推理服务；额度与可用模型由 freecode 账号决定。'),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'freecode',
              order: 80,
              label: () => 'Freecode',
            },
            FreecodeSection,
          ),
        );
      },
    };
  },
});
