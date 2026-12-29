window.__ModuleLoader__.load({
  id: 'dsh-freecode',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    const API = {
      status: '/freecode/ui/status',
      login: '/freecode/ui/login/start',
      cancel: '/freecode/ui/login/cancel',
      sync: '/freecode/ui/sync',
      logout: '/freecode/ui/logout',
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
      code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '15px', letterSpacing: '0.08em', fontWeight: 600, padding: '2px 6px', borderRadius: '6px', background: 'rgba(127,127,127,0.16)' },
      chips: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
      chip: { border: '1px solid rgba(127,127,127,0.3)', borderRadius: '999px', padding: '2px 10px', fontSize: '12px' },
      error: { color: '#dc2626', margin: 0, fontSize: '13px', whiteSpace: 'pre-wrap' },
      ok: { color: '#16a34a', margin: 0, fontSize: '13px' },
    };

    function modelChips(models) {
      return h(
        'div',
        { style: styles.chips },
        models.map((m) => h('span', { key: m.id, style: styles.chip, title: m.id }, m.label || m.id)),
      );
    }

    function FreecodeSection() {
      const [view, setView] = useState(null);
      const [busy, setBusy] = useState(null);
      const [error, setError] = useState(null);
      const [notice, setNotice] = useState(null);

      const applyView = useCallback((data) => {
        if (data && typeof data.status === 'string') setView(data);
      }, []);

      const load = useCallback(async () => {
        try {
          const data = await request(API.status);
          applyView(data);
          return data;
        } catch (e) {
          setError(e.message || String(e));
          return null;
        }
      }, [applyView]);

      useEffect(() => {
        load();
      }, [load]);

      const status = view && view.status;
      useEffect(() => {
        if (status === 'starting' || status === 'pending') {
          const timer = setInterval(() => {
            load();
          }, 1500);
          return () => clearInterval(timer);
        }
        const timer = setInterval(() => {
          load();
        }, 15000);
        return () => clearInterval(timer);
      }, [status, load]);

      const run = useCallback(
        async (action, label, { openLogin } = {}) => {
          if (busy) return;
          setBusy(label);
          setError(null);
          setNotice(null);
          try {
            const data = await request(action, 'POST');
            applyView(data);
            if (openLogin && data.pending && data.pending.verificationUriComplete) {
              try {
                window.open(data.pending.verificationUriComplete, '_blank', 'noopener,noreferrer');
              } catch {}
            }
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
        setNotice('模型列表已同步');
      }, [run]);

      const pending = view && view.pending;
      const models = (view && view.models) || [];
      const user = view && view.user;
      const desktop = (view && view.desktop) || null;

      return h(
        'div',
        { style: styles.wrap },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('h2', { style: styles.title }, 'Freecode 免费模型'),
          h('p', { style: styles.muted }, '登录 freecode 账号后，插件自动读取账号可用的免费模型并加入模型选择器，推理请求经本机回环网关直连 freecode 的推理接口。无需安装或运行 Freecode Desktop。'),
        ),
        h(
          'div',
          { style: styles.card },
          view === null
            ? h('p', { style: styles.muted }, '正在读取状态…')
            : status === 'signed_in'
              ? h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                    h('div', { style: { fontWeight: 600 } }, `已登录：${(user && (user.name || user.email)) || 'freecode 账号'}`),
                    user && user.email ? h('div', { style: styles.muted }, user.email) : null,
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('div', { style: styles.muted }, `已自动添加 ${models.length} 个模型到 DSH（提供商：${(view && view.providerId) || 'freecode'}）：`),
                    modelChips(models),
                  ),
                  h(
                    'div',
                    { style: styles.row },
                    h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: onSync }, busy === 'sync' ? '同步中…' : '同步模型'),
                    h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: () => run(API.logout, 'logout') }, busy === 'logout' ? '退出中…' : '退出登录'),
                  ),
                  desktop && desktop.connected
                    ? h('p', { style: { ...styles.muted, fontSize: '12px', margin: 0 } }, '同时检测到已登录的 Freecode Desktop，可作为备用通道。')
                    : null,
                )
              : status === 'pending' && pending
                ? h(
                    React.Fragment,
                    null,
                    h('div', { style: { fontWeight: 600 } }, '等待 freecode 授权'),
                    h(
                      'div',
                      { style: styles.muted },
                      '浏览器应已打开 freecode 登录/授权页。若未打开，点击下方按钮；登录 freecode 后确认授权码： ',
                      h('span', { style: styles.code }, pending.userCode),
                    ),
                    h(
                      'div',
                      { style: styles.row },
                      h(
                        'a',
                        { href: pending.verificationUriComplete, target: '_blank', rel: 'noopener noreferrer', style: { ...styles.primary, textDecoration: 'none', display: 'inline-block' } },
                        '打开 freecode 登录页',
                      ),
                      h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: () => run(API.cancel, 'cancel') }, '取消登录'),
                    ),
                    h('p', { style: styles.muted }, '授权完成后本页面会自动刷新，并自动添加免费模型。'),
                  )
                : h(
                    React.Fragment,
                    null,
                    h('div', { style: { fontWeight: 600 } }, status === 'error' ? '登录未完成' : status === 'starting' ? '正在获取登录码…' : '未登录'),
                    status === 'error' && view && view.error ? h('p', { style: styles.error }, view.error.message || '') : null,
                    h(
                      'div',
                      { style: styles.row },
                      h(
                        'button',
                        { type: 'button', style: styles.primary, disabled: !!busy, onClick: () => run(API.login, 'login', { openLogin: true }) },
                        busy === 'login' ? '正在打开…' : status === 'error' ? '重新登录 Freecode' : '登录 Freecode',
                      ),
                    ),
                    h('p', { style: styles.muted }, '点击后会打开 freecode.sh 的登录/授权页面；登录并确认授权码后，本插件自动读取账号和可用模型。'),
                  ),
        ),
        error ? h('p', { style: styles.error }, error) : null,
        notice ? h('p', { style: styles.ok }, notice) : null,
        h('p', { style: { ...styles.muted, fontSize: '12px' } }, '模型通过本机回环网关转发到 freecode 的推理接口；额度与可用模型由 freecode 账号决定。'),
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
