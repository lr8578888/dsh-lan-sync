/**
 * dsh-lan-sync — Client half.
 *
 * A tab in the Plugins page that shows this node, discovered peers, the diff
 * against a peer's snapshot, and the two apply actions. All state comes from
 * the Host's same-origin /lan-sync/api routes.
 */
window.__ModuleLoader__.load({
  id: 'dsh-lan-sync',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useState, useSyncExternalStore } = React
    const h = React.createElement

    const API = '/lan-sync/api'

    const DICT = {
      en: {
        tab: 'LAN sync',
        title: 'LAN sync',
        subtitle: 'Sync the plugin list and plugin configuration data between DeepSeek Harness instances on the same LAN.',
        localNode: 'This node',
        running: 'Peer API running',
        stopped: 'Peer API stopped',
        port: 'Peer port',
        discoveryPort: 'Discovery port',
        token: 'Sync token',
        show: 'Show',
        hide: 'Hide',
        copy: 'Copy',
        copied: 'Copied',
        tokenHint: 'Other machines must present this token. Set the same value under token in this plugin\'s config, or enter a peer\'s token below; pulling from a peer stores that peer\'s token only on this machine.',
        peers: 'Peers',
        scan: 'Scan',
        scanning: 'Scanning…',
        noPeers: 'No peers yet. Discovery broadcasts every few seconds; you can also add a machine by address.',
        addPeer: 'Add by address',
        host: 'Host',
        add: 'Add',
        remove: 'Remove',
        pull: 'Pull & compare',
        pulling: 'Pulling…',
        online: 'online',
        offline: 'offline',
        peerToken: 'Peer token',
        saveToken: 'Save token',
        compareTitle: 'Differences from peer',
        remoteCounts: '{bundles} bundles · {rows} plugin rows · {data} configuration entries',
        dataUnavailable: 'Configuration data unavailable on the peer',
        local: 'Local',
        peer: 'Peer',
        applyInventory: 'Apply plugin list',
        applyData: 'Apply configuration data',
        applying: 'Applying…',
        diffBundles: 'Plugin list',
        diffRows: 'Plugin rows',
        diffData: 'Configuration data',
        noDiff: 'No difference.',
        kindVersion: 'Version differs',
        kindEnablement: 'Enabled state differs',
        kindOnlyRemote: 'Only on the peer',
        kindOnlyLocal: 'Only on this node',
        kindAmbiguous: 'Several rows share this module',
        on: 'enabled',
        off: 'disabled',
        missing: 'not installed here',
        dataChanged: 'Configuration differs',
        dataSensitive: 'Contains secrets on both sides, skipped',
        dataOnlyRemote: 'Only on the peer',
        dataOnlyLocal: 'Only on this node',
        lastResult: 'Last operation',
        changed: 'Changed',
        skipped: 'Skipped',
        notFound: 'Not installed here',
        clear: 'Dismiss',
        error: 'Error',
        refresh: 'Refresh',
        tokenRequired: 'This peer requires its sync token.',
        hintInventory: 'Writes the peer\'s enabled/disabled state for every plugin both machines share. Missing plugins are only listed; install them from Plugins.',
        hintData: 'Writes the peer\'s configuration into this profile patch for every entry both machines share. Entries holding secrets are never transferred unless includeSensitive is on for the serving node.',
        currentlyActive: 'Configuration data collection is unavailable',
      },
      zh: {
        tab: '局域网同步',
        title: '局域网同步',
        subtitle: '在同一局域网内的多台 DeepSeek Harness 之间同步插件列表与插件配置数据。',
        localNode: '本机节点',
        running: '对端服务运行中',
        stopped: '对端服务未启动',
        port: '对端端口',
        discoveryPort: '发现端口',
        token: '同步令牌',
        show: '显示',
        hide: '隐藏',
        copy: '复制',
        copied: '已复制',
        tokenHint: '其他机器需要出示此令牌。可在本插件配置的 token 项填入同一个值，或在下方为某个对端单独填写令牌；令牌只保存在本机。',
        peers: '对端节点',
        scan: '扫描',
        scanning: '扫描中…',
        noPeers: '暂未发现对端。发现广播每隔几秒发送一次，也可以手动按地址添加。',
        addPeer: '按地址添加',
        host: '地址',
        add: '添加',
        remove: '移除',
        pull: '拉取并对比',
        pulling: '拉取中…',
        online: '在线',
        offline: '离线',
        peerToken: '对端令牌',
        saveToken: '保存令牌',
        compareTitle: '与对端的差异',
        remoteCounts: '{bundles} 个插件包 · {rows} 个插件行 · {data} 项配置',
        dataUnavailable: '对端未提供配置数据',
        local: '本机',
        peer: '对端',
        applyInventory: '应用插件列表',
        applyData: '应用配置数据',
        applying: '应用中…',
        diffBundles: '插件列表',
        diffRows: '插件行',
        diffData: '配置数据',
        noDiff: '没有差异。',
        kindVersion: '版本不同',
        kindEnablement: '启用状态不同',
        kindOnlyRemote: '仅对端有',
        kindOnlyLocal: '仅本机有',
        kindAmbiguous: '该模块在本机存在多行',
        on: '已启用',
        off: '已停用',
        missing: '本机未安装',
        dataChanged: '配置不同',
        dataSensitive: '双方均含密钥字段，已跳过',
        dataOnlyRemote: '仅对端有',
        dataOnlyLocal: '仅本机有',
        lastResult: '上次操作',
        changed: '已修改',
        skipped: '已跳过',
        notFound: '本机未安装',
        clear: '关闭',
        error: '错误',
        refresh: '刷新',
        tokenRequired: '该对端要求出示同步令牌。',
        hintInventory: '把对端每个「两台机器都装了」的插件的启用/停用状态写到本机。本机未安装的插件只列出，请到「插件」页安装。',
        hintData: '把对端的配置写入本机的 profile 补丁，仅限两台机器都存在的插件行。含密钥字段的配置项不会传输，除非对端开启了 includeSensitive。',
        currentlyActive: '配置数据采集不可用',
      },
    }

    const EMPTY_LOCALE = Object.freeze({ active: 'en', locales: [], revision: 0 })
    let clientCtx = null

    function apiLocale() {
      const ctx = clientCtx
      return ctx && ctx.locale ? ctx.locale : null
    }

    function subscribeLocale(onChange) {
      const locale = apiLocale()
      if (!locale || typeof locale.subscribe !== 'function') return () => {}
      const off = locale.subscribe(onChange)
      return () => {
        try {
          off()
        } catch {
          /* the store is already gone */
        }
      }
    }

    function readLocale() {
      const locale = apiLocale()
      if (!locale || typeof locale.getSnapshot !== 'function') return EMPTY_LOCALE
      return locale.getSnapshot() ?? EMPTY_LOCALE
    }

    function useLocale() {
      return useSyncExternalStore(subscribeLocale, readLocale, readLocale)
    }

    function translate(snapshot, key, params) {
      const id = snapshot && typeof snapshot.active === 'string' ? snapshot.active : 'en'
      const table = DICT[id] ?? DICT.en
      const template = table[key] ?? DICT.en[key] ?? key
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    async function callApi(name, body) {
      const init = { method: body === undefined ? 'GET' : 'POST', headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const response = await fetch(`${API}/${name}`, init)
      const text = await response.text()
      let payload
      try {
        payload = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.ok && payload && typeof payload.error === 'string') throw new Error(payload.error)
      return payload
    }

    const STYLE = `
      .dshLs{display:flex;flex-direction:column;gap:14px;padding:18px 22px 30px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
      .dshLs-title{font-size:16px;font-weight:600;margin:0}
      .dshLs-sub{color:var(--dsw-alias-label-secondary);font-size:12.5px;margin:0;max-width:760px}
      .dshLs-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;display:flex;flex-direction:column;gap:10px}
      .dshLs-head{display:flex;align-items:center;gap:8px;font-weight:600;font-size:13px}
      .dshLs-spacer{flex:1}
      .dshLs-muted{color:var(--dsw-alias-label-secondary)}
      .dshLs-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:6px 18px}
      .dshLs-grid>div{display:flex;gap:6px;align-items:baseline;min-width:0}
      .dshLs-key{color:var(--dsw-alias-label-secondary);font-size:12px}
      .dshLs-val{font-size:12.5px;word-break:break-all}
      .dshLs-tag{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap}
      .dshLs-tag.ok{color:var(--dsw-alias-state-success-primary);border-color:currentColor}
      .dshLs-tag.warn{color:var(--dsw-alias-state-warn-primary);border-color:currentColor}
      .dshLs-tag.err{color:var(--dsw-alias-state-error-primary);border-color:currentColor}
      .dshLs-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-2)}
      .dshLs-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none}
      .dshLs-dot.on{background:var(--dsw-alias-state-success-primary)}
      .dshLs-grow{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
      .dshLs-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dshLs-addr{color:var(--dsw-alias-label-secondary);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dshLs-btn{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;font-family:inherit}
      .dshLs-btn:hover:not(:disabled){background:var(--dsw-alias-bg-base)}
      .dshLs-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}
      .dshLs-btn:disabled{opacity:.45;cursor:default}
      .dshLs-input{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:8px;padding:4px 8px;font-size:12px;font-family:inherit;min-width:0}
      .dshLs-input.host{flex:1}
      .dshLs-input.port{width:78px}
      .dshLs-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);padding:2px 6px;border-radius:6px;word-break:break-all}
      .dshLs-list{display:flex;flex-direction:column;gap:6px}
      .dshLs-item{border:1px dashed var(--dsw-alias-border-l1);border-radius:9px;padding:7px 10px;display:flex;flex-direction:column;gap:4px}
      .dshLs-item .line{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12.5px}
      .dshLs-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .dshLs-error{color:var(--dsw-alias-state-error-primary);font-size:12px}
      .dshLs-json{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:170px;overflow:auto;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:7px;margin:0}
      .dshLs-add{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .dshLs-sep{height:1px;background:var(--dsw-alias-border-l1);margin:2px 0}
    `

    function countDiff(diff) {
      if (!diff) return 0
      const bundleChanges = (diff.bundles ?? []).filter((row) => row.kind === 'enablement' || row.kind === 'version').length
      const entryChanges = (diff.entries ?? []).filter((row) => row.kind === 'enablement').length
      return bundleChanges + entryChanges
    }

    function formatTime(value) {
      if (typeof value !== 'number' || value <= 0) return '—'
      try {
        return new Date(value).toLocaleTimeString()
      } catch {
        return String(value)
      }
    }

    function LanSyncTab() {
      const locale = useLocale()
      const t = useCallback((key, params) => translate(locale, key, params), [locale])
      const [status, setStatus] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')
      const [comparison, setComparison] = useState(null)
      const [report, setReport] = useState(null)
      const [showToken, setShowToken] = useState(false)
      const [copied, setCopied] = useState(false)
      const [tokenPrompt, setTokenPrompt] = useState('')
      const [tokenDraft, setTokenDraft] = useState('')
      const [hostDraft, setHostDraft] = useState('')
      const [portDraft, setPortDraft] = useState('47890')

      const refresh = useCallback(async () => {
        const payload = await callApi('status')
        setStatus(payload)
        return payload
      }, [])

      useEffect(() => {
        let alive = true
        const load = async (light) => {
          try {
            const payload = await callApi(light ? 'status?light=1' : 'status')
            if (!alive) return
            setStatus((previous) => ({
              ...(previous ?? {}),
              ...payload,
              local: payload.local ?? (previous ? previous.local : null),
            }))
            setError('')
          } catch (cause) {
            if (alive) setError(String(cause && cause.message ? cause.message : cause))
          }
        }
        void load(false)
        const timer = setInterval(() => void load(true), 5000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [])

      const run = useCallback(async (label, task) => {
        setBusy(label)
        setError('')
        try {
          return await task()
        } catch (cause) {
          setError(String(cause && cause.message ? cause.message : cause))
          return null
        } finally {
          setBusy('')
        }
      }, [])

      const onScan = useCallback(() => run('scan', async () => {
        const payload = await callApi('scan', {})
        if (payload && Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
        return payload
      }), [run])

      const onAdd = useCallback(() => run('add', async () => {
        const host = hostDraft.trim()
        const port = Number(portDraft)
        if (host === '' || !Number.isInteger(port)) {
          setError(t('error') + ': host/port')
          return null
        }
        const payload = await callApi('peers', { op: 'add', host, port })
        if (payload && Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
        setHostDraft('')
        return payload
      }), [hostDraft, portDraft, run, t])

      const onRemove = useCallback((key) => run('remove', async () => {
        const payload = await callApi('peers', { op: 'remove', key })
        if (payload && Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
        if (comparison && comparison.peer && comparison.peer.key === key) setComparison(null)
        return payload
      }), [comparison, run])

      const onSaveToken = useCallback((key) => run('token', async () => {
        const payload = await callApi('peers', { op: 'token', key, token: tokenDraft.trim() })
        if (payload && Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
        setTokenDraft('')
        setTokenPrompt('')
        return payload
      }), [run, tokenDraft])

      const onCompare = useCallback((key) => run('compare', async () => {
        const payload = await callApi('compare', { key })
        if (!payload || payload.ok !== true) {
          if (payload && payload.code === 'token-required') {
            setTokenPrompt(key)
            setError(t('tokenRequired'))
          } else {
            setError((payload && payload.error) || t('error'))
          }
          if (payload && Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
          return null
        }
        setComparison(payload)
        setReport(null)
        setTokenPrompt('')
        if (Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
        return payload
      }), [run, t])

      const onApply = useCallback((target) => run('apply', async () => {
        if (!comparison || !comparison.peer) return null
        const payload = await callApi('apply', { key: comparison.peer.key, target })
        if (!payload || payload.ok !== true) {
          setError((payload && payload.error) || t('error'))
          return null
        }
        setReport({ target, data: payload.report })
        if (Array.isArray(payload.peers)) setStatus((previous) => ({ ...(previous ?? {}), peers: payload.peers }))
        const fresh = await callApi('compare', { key: comparison.peer.key })
        if (fresh && fresh.ok === true) setComparison(fresh)
        return payload
      }), [comparison, run, t])

      const onCopyToken = useCallback(async () => {
        const token = status && typeof status.token === 'string' ? status.token : ''
        if (token === '') return
        try {
          await navigator.clipboard.writeText(token)
          setCopied(true)
          setTimeout(() => setCopied(false), 1600)
        } catch {
          setShowToken(true)
        }
      }, [status])

      const peers = status && Array.isArray(status.peers) ? status.peers : []
      const config = status && status.config ? status.config : {}
      const node = status && status.node ? status.node : {}
      const bridge = status && status.bridge ? status.bridge : {}
      const discovery = status && status.discovery ? status.discovery : {}
      const diff = comparison ? comparison.diff : null
      const token = status && typeof status.token === 'string' ? status.token : ''
      const busyAny = busy !== ''
      const canApplyInventory = useMemo(() => countDiff(diff) > 0, [diff])
      const canApplyData = useMemo(() => {
        if (!diff) return false
        return (diff.data ?? []).some((row) => row.status === 'changed'
          || (row.status === 'only-remote' && row.remoteSensitive !== true))
      }, [diff])

      const kindTag = (kind) => {
        if (kind === 'version') return h('span', { className: 'dshLs-tag warn' }, t('kindVersion'))
        if (kind === 'enablement') return h('span', { className: 'dshLs-tag warn' }, t('kindEnablement'))
        if (kind === 'only-remote') return h('span', { className: 'dshLs-tag' }, t('kindOnlyRemote'))
        if (kind === 'only-local') return h('span', { className: 'dshLs-tag' }, t('kindOnlyLocal'))
        return h('span', { className: 'dshLs-tag' }, t('kindAmbiguous'))
      }

      const renderBundleRow = (row, index) => h('div', { className: 'dshLs-item', key: `b-${row.name}-${row.kind}-${index}` }, h('div', { className: 'line' },
        kindTag(row.kind),
        h('code', { className: 'dshLs-code' }, row.name),
        row.kind === 'version' ? h('span', { className: 'dshLs-muted' }, `${row.localVersion ?? '—'} → ${row.remoteVersion ?? '—'}`) : null,
        row.kind === 'enablement' ? h('span', { className: 'dshLs-muted' }, `${row.localEnabled ? t('on') : t('off')} → ${row.remoteEnabled ? t('on') : t('off')}`) : null,
        row.kind === 'only-remote' ? h('span', { className: 'dshLs-muted' }, t('missing')) : null,
      ))

      const renderEntryRow = (row, index) => h('div', { className: 'dshLs-item', key: `e-${row.moduleName}-${index}` }, h('div', { className: 'line' },
        kindTag(row.kind),
        h('code', { className: 'dshLs-code' }, row.moduleName),
        row.kind === 'enablement' ? h('span', { className: 'dshLs-muted' }, `${row.localEnabled ? t('on') : t('off')} → ${row.remoteEnabled ? t('on') : t('off')}`) : null,
      ))

      const renderDataRow = (row, index) => {
        const key = `d-${row.entryId}-${index}`
        const head = h('div', { className: 'line' },
          h('span', { className: row.status === 'changed' ? 'dshLs-tag warn' : 'dshLs-tag' },
            row.status === 'changed' ? t('dataChanged') : row.status === 'sensitive' ? t('dataSensitive') : row.status === 'only-remote' ? t('dataOnlyRemote') : t('dataOnlyLocal')),
          h('code', { className: 'dshLs-code' }, row.entryId),
          row.moduleName ? h('span', { className: 'dshLs-muted' }, row.moduleName) : null,
        )
        if (row.status !== 'changed') {
          let preview = null
          if (row.status === 'only-remote' && row.remoteConfig !== null && row.remoteConfig !== undefined) {
            preview = h('div', null,
              h('div', { className: 'line' }, h('span', { className: 'dshLs-muted' }, t('peer'))),
              h('pre', { className: 'dshLs-json' }, JSON.stringify(row.remoteConfig, null, 2)),
            )
          }
          return h('div', { className: 'dshLs-item', key }, head, preview)
        }
        return h('div', { className: 'dshLs-item', key }, head,
          h('div', { className: 'line' }, h('span', { className: 'dshLs-muted' }, t('local'))),
          h('pre', { className: 'dshLs-json' }, JSON.stringify(row.localConfig, null, 2)),
          h('div', { className: 'line' }, h('span', { className: 'dshLs-muted' }, t('peer'))),
          h('pre', { className: 'dshLs-json' }, JSON.stringify(row.remoteConfig, null, 2)),
        )
      }

      const reportData = report && report.data ? report.data : { changed: [], skipped: [], missing: [] }

      return h('div', { className: 'dshLs' },
        h('style', null, STYLE),

        h('div', null,
          h('h2', { className: 'dshLs-title' }, t('title')),
          h('p', { className: 'dshLs-sub' }, t('subtitle')),
        ),

        error !== '' ? h('div', { className: 'dshLs-error' }, `${t('error')}: ${error}`) : null,

        h('section', { className: 'dshLs-card' },
          h('div', { className: 'dshLs-head' },
            h('span', null, t('localNode')),
            h('span', { className: bridge.listening ? 'dshLs-tag ok' : 'dshLs-tag err' },
              bridge.listening ? t('running') : `${t('stopped')}${bridge.error ? ` (${bridge.error})` : ''}`),
            discovery.listening ? null : h('span', { className: 'dshLs-tag warn' }, `${t('discoveryPort')} ${discovery.error ?? '?'}`),
            h('span', { className: 'dshLs-spacer' }),
            h('button', { type: 'button', className: 'dshLs-btn', disabled: busyAny, onClick: () => run('refresh', refresh) }, t('refresh')),
          ),
          h('div', { className: 'dshLs-grid' },
            h('div', null, h('span', { className: 'dshLs-key' }, 'name'), h('span', { className: 'dshLs-val' }, node.name ?? '—')),
            h('div', null, h('span', { className: 'dshLs-key' }, 'profile'), h('span', { className: 'dshLs-val' }, node.profile ?? '—')),
            h('div', null, h('span', { className: 'dshLs-key' }, t('port')), h('span', { className: 'dshLs-val' }, String(config.port ?? '—'))),
            h('div', null, h('span', { className: 'dshLs-key' }, t('discoveryPort')), h('span', { className: 'dshLs-val' }, String(config.discoveryPort ?? '—'))),
            h('div', null, h('span', { className: 'dshLs-key' }, 'ip'), h('span', { className: 'dshLs-val' }, Array.isArray(node.addresses) && node.addresses.length > 0 ? node.addresses.join(', ') : '—')),
            h('div', null, h('span', { className: 'dshLs-key' }, 'bundles/rows/data'),
              h('span', { className: 'dshLs-val' }, status && status.local ? `${status.local.bundles} / ${status.local.entries} / ${status.local.dataEntries}` : '—')),
          ),
          h('div', { className: 'dshLs-sep' }),
          h('div', { className: 'dshLs-actions' },
            h('span', { className: 'dshLs-key' }, t('token')),
            h('code', { className: 'dshLs-code' }, token === '' ? '—' : showToken ? token : `••••••••••••${token.slice(-4)}`),
            h('button', { type: 'button', className: 'dshLs-btn', onClick: () => setShowToken((value) => !value) }, showToken ? t('hide') : t('show')),
            h('button', { type: 'button', className: 'dshLs-btn', onClick: onCopyToken }, copied ? t('copied') : t('copy')),
          ),
          h('p', { className: 'dshLs-sub' }, t('tokenHint')),
        ),

        h('section', { className: 'dshLs-card' },
          h('div', { className: 'dshLs-head' },
            h('span', null, t('peers')),
            h('span', { className: 'dshLs-tag' }, String(peers.length)),
            h('span', { className: 'dshLs-spacer' }),
            h('button', { type: 'button', className: 'dshLs-btn', disabled: busyAny, onClick: onScan },
              busy === 'scan' ? t('scanning') : t('scan')),
          ),
          peers.length === 0
            ? h('p', { className: 'dshLs-sub' }, t('noPeers'))
            : h('div', { className: 'dshLs-list' }, peers.map((peer) => h('div', { key: peer.key },
              h('div', { className: 'dshLs-row' },
                h('span', { className: peer.online ? 'dshLs-dot on' : 'dshLs-dot' }),
                h('div', { className: 'dshLs-grow' },
                  h('span', { className: 'dshLs-name' }, peer.name || `${peer.host}:${peer.port}`),
                  h('span', { className: 'dshLs-addr' },
                    `${peer.host}:${peer.port}${peer.profile ? ` · ${peer.profile}` : ''} · ${peer.online ? t('online') : t('offline')} · ${formatTime(peer.lastSeen)}`),
                ),
                h('button', { type: 'button', className: 'dshLs-btn primary', disabled: busyAny, onClick: () => onCompare(peer.key) },
                  busy === 'compare' ? t('pulling') : t('pull')),
                h('button', { type: 'button', className: 'dshLs-btn', disabled: busyAny, onClick: () => onRemove(peer.key) }, t('remove')),
              ),
              tokenPrompt === peer.key ? h('div', { className: 'dshLs-add', style: { marginTop: '6px' } },
                h('span', { className: 'dshLs-key' }, t('peerToken')),
                h('input', {
                  className: 'dshLs-input host',
                  value: tokenDraft,
                  placeholder: 'token',
                  onChange: (event) => setTokenDraft(event.target.value),
                }),
                h('button', { type: 'button', className: 'dshLs-btn', disabled: busyAny || tokenDraft.trim() === '', onClick: () => onSaveToken(peer.key) }, t('saveToken')),
              ) : null,
            ))),
          h('div', { className: 'dshLs-add' },
            h('span', { className: 'dshLs-key' }, t('addPeer')),
            h('input', { className: 'dshLs-input host', value: hostDraft, placeholder: '192.168.1.20', onChange: (event) => setHostDraft(event.target.value) }),
            h('input', { className: 'dshLs-input port', value: portDraft, placeholder: '47890', onChange: (event) => setPortDraft(event.target.value) }),
            h('button', { type: 'button', className: 'dshLs-btn', disabled: busyAny, onClick: onAdd }, t('add')),
          ),
        ),

        comparison && diff
          ? h('section', { className: 'dshLs-card' },
            h('div', { className: 'dshLs-head' },
              h('span', null, t('compareTitle')),
              h('code', { className: 'dshLs-code' }, comparison.peer ? (comparison.peer.name || comparison.peer.host) : '—'),
              h('span', { className: 'dshLs-spacer' }),
              h('span', { className: 'dshLs-tag' },
                comparison.remote && comparison.remote.counts
                  ? t('remoteCounts', {
                    bundles: comparison.remote.counts.bundles,
                    rows: comparison.remote.counts.entries,
                    data: comparison.remote.counts.dataEntries,
                  })
                  : ''),
            ),
            comparison.remote && comparison.remote.counts && comparison.remote.counts.dataAvailable === false
              ? h('div', { className: 'dshLs-sub' }, t('dataUnavailable'))
              : null,
            h('div', { className: 'dshLs-head' }, h('span', null, t('diffBundles')), h('span', { className: 'dshLs-tag' }, String((diff.bundles ?? []).length))),
            (diff.bundles ?? []).length === 0 ? h('div', { className: 'dshLs-sub' }, t('noDiff')) : h('div', { className: 'dshLs-list' }, diff.bundles.map(renderBundleRow)),
            (diff.entries ?? []).length > 0 ? h('div', { className: 'dshLs-head' }, h('span', null, t('diffRows')), h('span', { className: 'dshLs-tag' }, String(diff.entries.length))) : null,
            (diff.entries ?? []).length > 0 ? h('div', { className: 'dshLs-list' }, diff.entries.map(renderEntryRow)) : null,
            h('div', { className: 'dshLs-head' }, h('span', null, t('diffData')), h('span', { className: 'dshLs-tag' }, String((diff.data ?? []).length))),
            (diff.data ?? []).length === 0 ? h('div', { className: 'dshLs-sub' }, t('noDiff')) : h('div', { className: 'dshLs-list' }, diff.data.map(renderDataRow)),
            h('div', { className: 'dshLs-sep' }),
            h('div', { className: 'dshLs-actions' },
              h('button', { type: 'button', className: 'dshLs-btn primary', disabled: busyAny || !canApplyInventory, onClick: () => onApply('inventory') },
                busy === 'apply' ? t('applying') : t('applyInventory')),
              h('button', { type: 'button', className: 'dshLs-btn primary', disabled: busyAny || !canApplyData, onClick: () => onApply('data') },
                busy === 'apply' ? t('applying') : t('applyData')),
            ),
            h('p', { className: 'dshLs-sub' }, t('hintInventory')),
            h('p', { className: 'dshLs-sub' }, t('hintData')),
          )
          : null,

        report
          ? h('section', { className: 'dshLs-card' },
            h('div', { className: 'dshLs-head' },
              h('span', null, `${t('lastResult')} · ${report.target === 'data' ? t('diffData') : t('diffBundles')}`),
              h('span', { className: 'dshLs-spacer' }),
              h('button', { type: 'button', className: 'dshLs-btn', onClick: () => setReport(null) }, t('clear')),
            ),
            (reportData.changed ?? []).length > 0 ? h('div', { className: 'dshLs-list' },
              h('div', { className: 'dshLs-head' }, h('span', null, t('changed')), h('span', { className: 'dshLs-tag' }, String(reportData.changed.length))),
              reportData.changed.map((row, index) => h('div', { className: 'dshLs-item', key: `c-${index}` }, h('div', { className: 'line' },
                h('code', { className: 'dshLs-code' }, row.name ?? row.entryId ?? '—'),
                row.from !== undefined ? h('span', { className: 'dshLs-muted' }, `${row.from ? t('on') : t('off')} → ${row.to ? t('on') : t('off')}`) : null,
                row.application ? h('span', { className: 'dshLs-tag ok' }, row.application) : null,
                row.restartReason ? h('span', { className: 'dshLs-tag warn' }, row.restartReason) : null,
              ))),
            ) : null,
            (reportData.skipped ?? []).length > 0 ? h('div', { className: 'dshLs-list' },
              h('div', { className: 'dshLs-head' }, h('span', null, t('skipped')), h('span', { className: 'dshLs-tag' }, String(reportData.skipped.length))),
              reportData.skipped.map((row, index) => h('div', { className: 'dshLs-item', key: `s-${index}` }, h('div', { className: 'line' },
                h('code', { className: 'dshLs-code' }, row.name ?? row.entryId ?? '—'),
                h('span', { className: 'dshLs-muted' }, String(row.reason ?? '')),
              ))),
            ) : null,
            (reportData.missing ?? []).length > 0 ? h('div', { className: 'dshLs-list' },
              h('div', { className: 'dshLs-head' }, h('span', null, t('notFound')), h('span', { className: 'dshLs-tag' }, String(reportData.missing.length))),
              reportData.missing.map((row, index) => h('div', { className: 'dshLs-item', key: `m-${index}` }, h('div', { className: 'line' },
                h('code', { className: 'dshLs-code' }, row.name ?? row.entryId ?? '—'),
              ))),
            ) : null,
            reportData.error ? h('div', { className: 'dshLs-error' }, String(reportData.error)) : null,
          )
          : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        clientCtx = ctx
        // A reloaded client generation may find its own dictionaries already
        // registered; keep the existing ones instead of failing the tab.
        const register = (locale, dict) => {
          try {
            ctx.locale.register('lanSync', locale, dict)
          } catch {
            /* namespace already populated by this plugin */
          }
        }
        register('en', DICT.en)
        register('zh', DICT.zh)
        ctx.slots.inject('plugins.tab', () => ctx.slots.register(
          {
            name: 'plugins.tab',
            id: 'lan-sync',
            order: 20,
            label: () => translate(apiLocale() && typeof apiLocale().getSnapshot === 'function' ? apiLocale().getSnapshot() : EMPTY_LOCALE, 'tab'),
          },
          LanSyncTab,
        ))
      },
    }
  },
})