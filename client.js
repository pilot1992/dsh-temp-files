/**
 * Temporary-file marks, browser half.
 *
 * Two surfaces share one registry:
 *
 * - `conversation.composer.dock`: a native statistics-style pill beside the
 *   composer readings. It opens a popover portaled to the document body, fixed
 *   above the pill, so it covers the conversation instead of growing the
 *   composer. The popover's head (scope switch, manual marking) stays pinned;
 *   only the project groups scroll, and every project group collapses.
 * - `main` keyed `temp-files` with a `sidebar.panellist` entry: the global page
 *   lists every mark on this machine, grouped by project, and can mark files by
 *   hand. `layout.selectPanel('temp-files')` opens it from the popover.
 *
 * Everything both surfaces show and change goes through the Host half's routes,
 * which write the same registry the agent tools use. Deletes always need a
 * second click.
 *
 * @module dsh-temp-files/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-temp-files',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    /** Locale namespace for this plugin's dictionary. */
    const NS = 'temp-files'
    /** Route prefix, document-relative so it follows whatever mount served the page. */
    const ROUTE = 'dsh-temp-files'
    /** Refresh cadence while a surface is open (a notification, not a live feed). */
    const REFRESH_OPEN_MS = 15000
    /** Slower cadence while the popover stays collapsed. */
    const REFRESH_IDLE_MS = 20000
    /** Main-panel key and sidebar entry id; the sidebar and layout agree on it. */
    const PANEL_ID = 'temp-files'

    const en = {
      trigger: 'Temp files',
      triggerTitle: 'Files marked as temporary; open to reference, mark, or clean them',
      panelLabel: 'Temporary files',
      title: 'Temporary files',
      summary: '{files} file{fs} · {projects} project{ps}',
      summaryEmpty: 'No marks yet',
      intro: 'Files that are very likely throwaway. The AI marks them as it works; you can add any path yourself. Deleting removes the file from disk.',
      empty: 'Nothing marked as temporary here.',
      emptyHint: 'The AI marks throwaway files as it creates them. Paste a path below to mark one yourself.',
      emptyAll: 'No temporary files are marked on this machine.',
      emptyAllHint: 'Marks appear here as soon as the AI or you mark a file.',
      manualLabel: 'Mark by hand',
      pathPlaceholder: 'File path, absolute or relative to this project',
      pagePathPlaceholder: 'File path, absolute or relative to the project below',
      notePlaceholder: 'Why it is temporary (optional)',
      projectField: 'Project directory',
      projectPlaceholder: 'Project folder this mark belongs to',
      projectRequired: 'Enter the project directory first.',
      markButton: 'Mark',
      marking: 'Marking…',
      pathRequired: 'Enter a file path first.',
      marked: 'Marked.',
      markFailed: 'Could not mark that path: {message}',
      errEmptyPath: 'Enter a file path first.',
      errNoProject: 'The file cannot be filed under a project.',
      errMissing: 'That path does not exist or cannot be read.',
      errDirectory: 'That path is a directory; only files can be marked.',
      errLimit: 'Too many pending marks. Clean some up first.',
      errNoIds: 'No mark was selected.',
      errUnknown: 'The Host refused the request.',
      scopeLabel: 'Show',
      scopeCurrent: 'This project',
      scopeAll: 'All projects',
      refresh: 'Refresh',
      loading: 'Loading…',
      collapse: 'Collapse',
      retry: 'Retry',
      loadFailed: 'Could not load the marks: {message}',
      reference: 'Reference',
      referenced: 'Path inserted into the composer.',
      copy: 'Copy',
      copyAria: 'Copy the path of {path}',
      copied: 'Path copied to the clipboard.',
      copyFailed: 'Could not copy the path.',
      keep: 'Keep',
      kept: '{count} mark{fs} removed; the file{fs} stayed.',
      keepFailed: 'Could not update the mark: {message}',
      delete: 'Delete',
      deleteConfirm: 'Confirm delete',
      deleteCancel: 'Cancel',
      deleteWarning: 'Deletes the file from disk. This cannot be undone.',
      deleted: '{count} file{fs} deleted.',
      missingCleared: '{count} mark{fs} cleared; the file{fs} {was} already gone.',
      deletedWithMissing: '{deleted} file{df} deleted; {missing} mark{mf} cleared because the file{mf} {was} already gone.',
      deleteFailed: '{count} file{fs} could not be deleted: {message}',
      resolveFailed: 'Could not resolve the marks: {message}',
      sourceAi: 'AI',
      sourceUser: 'Manual',
      missing: 'file missing',
      currentProject: 'this project',
      groupCount: '{count}',
      groupToggle: 'Show or hide the marks of {project}',
      pageTitle: 'Temporary files',
      pageSummary: 'Every mark on this machine',
      pageIntro: 'All temporary-file marks, grouped by project. Marking never moves or deletes a file, and the AI uses the same registry.',
      openPage: 'Open the full page',
      storeHint: 'Marks are stored at {path}. Turning the plugin off never deletes any file.',
      storeHintShort: 'Marks are stored on this machine only.',
      deleteAria: 'Delete {path}',
      deleteConfirmAria: 'Confirm deleting {path}',
      keepAria: 'Keep {path}',
      referenceAria: 'Insert the path of {path} into the composer',
    }

    const zh = {
      trigger: '临时文件',
      triggerTitle: '标记为临时的文件；点开可以引用、标注或清理',
      panelLabel: '临时文件',
      title: '临时文件',
      summary: '{files} 个 · {projects} 个项目',
      summaryEmpty: '还没有标记',
      intro: '这些是很可能不再复用的文件。AI 工作时会自动标记，你也可以手动补充；删除会真的从磁盘上删掉文件。',
      empty: '这里还没有标记任何临时文件。',
      emptyHint: 'AI 创建一次性文件时会自动标记；也可以在下面粘贴一个路径手动标注。',
      emptyAll: '本机还没有任何临时文件标记。',
      emptyAllHint: 'AI 或你标注文件后，会出现在这里。',
      manualLabel: '手动标注',
      pathPlaceholder: '文件路径，绝对路径或相对本项目',
      pagePathPlaceholder: '文件路径，绝对路径或相对下面的项目目录',
      notePlaceholder: '为什么是临时的（可选）',
      projectField: '项目目录',
      projectPlaceholder: '这条标记属于哪个项目目录',
      projectRequired: '请先填写项目目录。',
      markButton: '标注',
      marking: '标注中…',
      pathRequired: '请先填写文件路径。',
      marked: '已标注。',
      markFailed: '标注失败：{message}',
      errEmptyPath: '请先填写文件路径。',
      errNoProject: '无法确定这个文件属于哪个项目。',
      errMissing: '这个路径不存在或读不到。',
      errDirectory: '这是一个目录；只能标记文件。',
      errLimit: '未处理的标记太多了，先清理一些再标记。',
      errNoIds: '没有选择要处理的标记。',
      errUnknown: 'Host 拒绝了这次请求。',
      scopeLabel: '显示范围',
      scopeCurrent: '当前项目',
      scopeAll: '全部项目',
      refresh: '刷新',
      loading: '加载中…',
      collapse: '收起',
      retry: '重试',
      loadFailed: '读取标记失败：{message}',
      reference: '引用',
      referenced: '已把路径插入输入框。',
      copy: '复制',
      copyAria: '复制 {path} 的路径',
      copied: '路径已复制到剪贴板。',
      copyFailed: '复制失败。',
      keep: '保留',
      kept: '已清除 {count} 个标记，文件保留。',
      keepFailed: '更新标记失败：{message}',
      delete: '删除',
      deleteConfirm: '确认删除',
      deleteCancel: '取消',
      deleteWarning: '会从磁盘删除文件，无法撤销。',
      deleted: '已删除 {count} 个文件。',
      missingCleared: '已清除 {count} 个标记，文件本来就不在了。',
      deletedWithMissing: '已删除 {deleted} 个文件；另外 {missing} 个标记已清除，文件本来就不在了。',
      deleteFailed: '有 {count} 个文件没删掉：{message}',
      resolveFailed: '处理标记失败：{message}',
      sourceAi: 'AI',
      sourceUser: '手动',
      missing: '文件已不存在',
      currentProject: '当前项目',
      groupCount: '{count} 个',
      groupToggle: '展开或收起 {project} 的标记',
      pageTitle: '临时文件',
      pageSummary: '本机所有临时文件标记',
      pageIntro: '本机所有临时文件标记，按项目分组。标记只登记，不移动也不删除文件；AI 用的是同一份登记表。',
      openPage: '打开全局页面',
      storeHint: '标记保存在 {path}；关掉插件不会删除任何文件。',
      storeHintShort: '标记只保存在本机。',
      deleteAria: '删除 {path}',
      deleteConfirmAria: '确认删除 {path}',
      keepAria: '保留 {path}',
      referenceAria: '把 {path} 的路径插入输入框',
    }

    /**
     * Last frame per surface (`''` for the global page), so reopening a surface
     * shows data immediately instead of flashing its loading state. It is a
     * display cache, not state: the Host registry stays the only truth.
     */
    const CACHE = new Map()

    /** Counter behind unique CSS anchor names for every mounted dock entry. */
    let ANCHOR_SEQ = 0

    /** Fill `{name}` placeholders in one dictionary template. */
    function fill(template, values) {
      if (values === undefined || values === null) return template
      return String(template).replace(/\{(\w+)\}/g, (match, key) => {
        const value = values[key]
        return value === undefined || value === null ? match : String(value)
      })
    }

    /** Message text for an arbitrary rejection. */
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    /** English plural suffix; the zh templates ignore it. */
    function plural(count) {
      return count === 1 ? '' : 's'
    }

    /** Local `MM-DD HH:mm` for a timestamp. */
    function formatTime(value) {
      const date = typeof value === 'number' ? new Date(value) : null
      if (date === null || Number.isNaN(date.getTime())) return ''
      const pad = number => String(number).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /** A Host refusal carrying a stable code the surfaces can localize. */
    function panelError(code, message) {
      const error = new Error(message)
      error.panelCode = typeof code === 'string' && code !== '' ? code : undefined
      return error
    }

    /** Read one JSON response, keeping the Host's stable failure code. */
    async function readJson(response) {
      let value = null
      try {
        value = await response.json()
      } catch {
        value = null
      }
      if (!response.ok || value === null || typeof value !== 'object' || value.ok !== true) {
        const code = value !== null && typeof value === 'object' && typeof value.code === 'string' ? value.code : undefined
        const detail = value !== null && typeof value === 'object' && typeof value.error === 'string'
          ? value.error
          : `HTTP ${response.status}`
        throw panelError(code, detail)
      }
      return value
    }

    /** Post one panel operation. */
    async function postJson(route, body) {
      const response = await fetch(`${ROUTE}/${route}`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return await readJson(response)
    }

    /** Copy text, reporting through the surface's notice setter. */
    function copyPath(text, report) {
      try {
        if (navigator !== undefined && navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(text).then(() => report(true), () => report(false))
          return
        }
      } catch {
        /* report the failure below */
      }
      report(false)
    }

    /** Host failure code -> dictionary key; unknown codes fall back to the Host text. */
    const ERROR_KEYS = {
      'empty-path': 'errEmptyPath',
      'no-project': 'errNoProject',
      'no-ids': 'errNoIds',
      missing: 'errMissing',
      directory: 'errDirectory',
      limit: 'errLimit',
    }

    /** Localized sentence for one Host refusal, else the given template with its message. */
    function failureText(t, failure, templateKey) {
      const mapped = typeof failure?.panelCode === 'string' ? ERROR_KEYS[failure.panelCode] : undefined
      if (mapped !== undefined) return t(mapped)
      return t(templateKey, { message: messageOf(failure) })
    }

    /** Localized reason for one unresolved file in a delete result. */
    function failedReason(t, failure) {
      if (failure?.code === 'directory') return t('errDirectory')
      return typeof failure?.reason === 'string' && failure.reason !== '' ? failure.reason : messageOf(failure)
    }

    /** Notice for a finished keep/delete result. */
    function resolveNotice(t, value, ids, action) {
      const deletedCount = Array.isArray(value.deleted) ? value.deleted.length : 0
      const missingCount = Array.isArray(value.missing) ? value.missing.length : 0
      const failedRows = Array.isArray(value.failed) ? value.failed : []
      if (failedRows.length > 0) {
        return {
          tone: 'error',
          text: t('deleteFailed', {
            count: failedRows.length,
            fs: plural(failedRows.length),
            message: failedReason(t, failedRows[0]),
          }),
        }
      }
      if (action === 'keep') {
        const count = Array.isArray(value.kept) ? value.kept.length : ids.length
        return { tone: 'ok', text: t('kept', { count, fs: plural(count) }) }
      }
      if (deletedCount === 0 && missingCount > 0) {
        return {
          tone: 'info',
          text: t('missingCleared', { count: missingCount, fs: plural(missingCount), was: missingCount === 1 ? 'was' : 'were' }),
        }
      }
      if (missingCount > 0) {
        return {
          tone: 'ok',
          text: t('deletedWithMissing', {
            deleted: deletedCount,
            df: plural(deletedCount),
            missing: missingCount,
            mf: plural(missingCount),
            was: missingCount === 1 ? 'was' : 'were',
          }),
        }
      }
      const count = deletedCount === 0 ? ids.length : deletedCount
      return { tone: 'ok', text: t('deleted', { count, fs: plural(count) }) }
    }

    /** The trigger glyph: a sheet with a dotted edge and a clock. */
    const TRIGGER_ICON = h('svg', {
      viewBox: '0 0 16 16',
      width: 14,
      height: 14,
      'aria-hidden': 'true',
      className: 'dtf-trigger-icon',
    },
      h('path', { d: 'M4 1.75h5.1L12.5 5.2v2.3', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      h('path', { d: 'M4 1.75A1.25 1.25 0 0 0 2.75 3v10A1.25 1.25 0 0 0 4 14.25h5.6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      h('path', { d: 'M8.9 1.95v3.4h3.4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' }),
      h('path', { d: 'M11.4 9.2h3.2v3.2h-3.2z', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeDasharray: '1.6 1.6' }),
    )

    /** Sidebar panel glyph, drawn in the rail's currentColor. */
    function PanelIcon({ size }) {
      const edge = typeof size === 'number' && size > 0 ? size : 16
      return h('svg', {
        viewBox: '0 0 16 16',
        width: edge,
        height: edge,
        'aria-hidden': 'true',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: { display: 'block' },
      },
        h('path', { d: 'M3.4 2.4h5.1l3.2 3.2v4.6' }),
        h('path', { d: 'M3.4 2.4a1 1 0 0 0-1 1v9.2a1 1 0 0 0 1 1h4.3' }),
        h('path', { d: 'M8.5 2.7v3.2h3.1' }),
        h('path', { d: 'M11.3 9.6h2.4v2.4h-2.4z', strokeDasharray: '1.4 1.4' }),
      )
    }

    /** Chevron for a collapsible project group. */
    const CHEVRON = h('svg', { viewBox: '0 0 12 12', width: 12, height: 12, 'aria-hidden': 'true', className: 'dtf-chevron-mark' },
      h('path', { d: 'M4.5 2.5 8 6l-3.5 3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
    )

    const CSS = `
      /* ---- composer trigger: native statistics pill ---- */
      .dtf-root {
        display: inline-flex;
        flex: none;
        min-width: 0;
        font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
        line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
      }
      .dtf-trigger {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        box-sizing: border-box;
        max-width: 100%;
        padding: 1px 8px;
        border: none;
        border-radius: var(--dsw-radius-sm, 8px);
        background: transparent;
        color: var(--dsw-alias-label-tertiary);
        font: inherit;
        font-size: inherit;
        font-variant-numeric: tabular-nums;
        line-height: inherit;
        white-space: nowrap;
        cursor: pointer;
      }
      .dtf-trigger-icon { width: 14px; height: 14px; flex: none; display: block; }
      .dtf-trigger-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .dtf-count { flex: none; color: var(--dsw-alias-label-secondary); }
      .dtf-trigger[aria-expanded='true'] {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-secondary);
      }
      @media (hover: hover) {
        .dtf-trigger:hover {
          background: var(--dsw-alias-interactive-bg-hover);
          color: var(--dsw-alias-label-secondary);
        }
      }
      .dtf-trigger:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: 1px;
      }

      /* ---- popover: fixed above the pill, portaled to the body ---- */
      .dtf-panel {
        position: fixed;
        z-index: 1100;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        width: min(560px, calc(100vw - 24px));
        max-width: calc(100vw - 24px);
        max-height: min(460px, calc(100dvh - 120px));
        overflow: hidden;
        border: 0;
        border-radius: var(--dsw-radius-lg, 12px);
        background: var(--dsw-specific-menu, var(--dsw-alias-bg-overlay));
        backdrop-filter: var(--dsw-menu-backdrop-filter, none);
        --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
        box-shadow: var(--dsw-elevation-prominent, none);
        color: var(--dsw-alias-label-primary);
        font-size: 12px;
        line-height: 18px;
        text-align: left;
        right: max(12px, anchor(right));
        bottom: max(12px, calc(anchor(top) + 8px));
      }
      /* Runtimes without CSS anchor positioning still get a sane fixed seat. */
      @supports not (position-anchor: --dtf-anchor) {
        .dtf-panel {
          right: 12px;
          bottom: calc(96px + env(safe-area-inset-bottom, 0px));
        }
      }
      .dtf-panel:focus { outline: none; }

      /* The pinned head never scrolls: title, scope, manual marking, notices. */
      .dtf-pin {
        flex: none;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px 12px 8px;
        border-bottom: 0.5px solid var(--dsw-alias-border-l1);
      }
      .dtf-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-x: hidden;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 8px 12px;
      }
      .dtf-foot {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 12px 10px;
        border-top: 0.5px solid var(--dsw-alias-border-l1);
      }
      .dtf-foot-hint { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 11px; }

      /* ---- shared pieces ---- */
      .dtf-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
      .dtf-head-text { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex-wrap: wrap; }
      .dtf-title { font-size: 13px; line-height: 20px; font-weight: 600; }
      .dtf-summary { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
      .dtf-head-actions { display: flex; align-items: center; gap: 10px; flex: none; }
      .dtf-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
      .dtf-link {
        border: none;
        background: transparent;
        padding: 0;
        color: var(--dsw-alias-brand-primary);
        font: inherit;
        font-size: 12px;
        line-height: 18px;
        cursor: pointer;
        white-space: nowrap;
      }
      .dtf-link:disabled { opacity: 0.5; cursor: default; }
      .dtf-link:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: 2px;
        border-radius: 4px;
      }
      .dtf-scope {
        display: inline-flex;
        align-self: flex-start;
        gap: 2px;
        padding: 2px;
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1));
      }
      .dtf-scope-btn {
        box-sizing: border-box;
        height: 22px;
        padding: 0 8px;
        border: none;
        border-radius: calc(var(--dsw-radius-sm, 8px) - 2px);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
        white-space: nowrap;
      }
      .dtf-scope-btn[aria-pressed='true'] {
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
      }
      .dtf-scope-btn:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: 1px;
      }
      .dtf-form { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .dtf-form-label { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .dtf-input {
        box-sizing: border-box;
        min-width: 120px;
        height: 28px;
        padding: 0 8px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 12px;
      }
      .dtf-input::placeholder { color: var(--dsw-alias-label-secondary); }
      .dtf-input:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: 0;
        border-color: var(--dsw-alias-brand-primary);
      }
      .dtf-grow { flex: 2 1 200px; }
      .dtf-slim { flex: 1 1 140px; }
      .dtf-primary {
        box-sizing: border-box;
        flex: none;
        height: 28px;
        padding: 0 12px;
        border: none;
        border-radius: var(--dsw-radius-sm, 8px);
        background: var(--dsw-alias-brand-primary);
        color: var(--dsw-alias-label-primary-foreground, #ffffff);
        font: inherit;
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
      }
      .dtf-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); }
      .dtf-primary:disabled { opacity: 0.5; cursor: default; }
      .dtf-primary:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: 1px;
      }
      .dtf-notice { margin: 0; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
      .dtf-notice-ok { color: var(--dsw-alias-state-success-primary); }
      .dtf-notice-info { color: var(--dsw-alias-label-secondary); }
      .dtf-notice-error { color: var(--dsw-alias-state-error-primary); }
      .dtf-groups { display: flex; flex-direction: column; gap: 10px; }
      .dtf-group { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .dtf-group-head {
        display: flex;
        align-items: baseline;
        gap: 6px;
        width: 100%;
        min-width: 0;
        padding: 4px 2px;
        border: none;
        border-radius: var(--dsw-radius-sm, 8px);
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .dtf-group-head:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dtf-group-head:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: -1px;
      }
      .dtf-chevron { flex: none; display: inline-flex; color: var(--dsw-alias-label-secondary); transition: transform 120ms ease-out; }
      .dtf-chevron-open { transform: rotate(90deg); }
      .dtf-chevron-mark { display: block; }
      @media (prefers-reduced-motion: reduce) {
        .dtf-chevron { transition: none; }
      }
      .dtf-group-name { flex: none; font-weight: 600; }
      .dtf-group-count { flex: none; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
      .dtf-group-tag {
        flex: none;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1));
        color: var(--dsw-alias-brand-primary);
        font-size: 11px;
        line-height: 16px;
      }
      .dtf-group-path {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--dsw-alias-label-secondary);
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
        font-size: 11px;
        text-align: right;
        direction: rtl;
      }
      .dtf-list { list-style: none; margin: 0; padding: 0 0 2px; display: flex; flex-direction: column; }
      .dtf-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 0;
        border-top: 0.5px solid var(--dsw-alias-border-l1);
      }
      .dtf-row:first-child { border-top: none; }
      .dtf-row-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 auto; }
      .dtf-path {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
        font-size: 12px;
      }
      .dtf-row-meta { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
      .dtf-note { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dtf-chip {
        flex: none;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1));
        color: var(--dsw-alias-label-secondary);
        font-size: 10px;
        line-height: 15px;
      }
      .dtf-chip-user { color: var(--dsw-alias-label-primary); }
      .dtf-chip-warn { color: var(--dsw-alias-state-warn-primary); }
      .dtf-time { flex: none; font-variant-numeric: tabular-nums; }
      .dtf-inline-warn {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--dsw-alias-state-warn-primary);
      }
      .dtf-row-actions { display: flex; align-items: center; gap: 2px; flex: none; }
      .dtf-action {
        box-sizing: border-box;
        height: 22px;
        padding: 0 6px;
        border: none;
        border-radius: var(--dsw-radius-sm, 8px);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font: inherit;
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
        white-space: nowrap;
      }
      .dtf-action:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .dtf-action:disabled { opacity: 0.5; cursor: default; }
      .dtf-action:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary));
        outline-offset: 1px;
      }
      .dtf-danger { color: var(--dsw-alias-state-error-primary); }
      .dtf-danger:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary); }
      .dtf-empty { display: flex; flex-direction: column; gap: 2px; padding: 8px 2px; }
      .dtf-empty-title { margin: 0; font-weight: 600; }
      .dtf-footer { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; overflow-wrap: anywhere; }

      /* ---- global page ---- */
      .dtf-page {
        --dtf-page-inset: clamp(24px, 4vw, 48px);
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        height: 100%;
        padding: 0 var(--dtf-page-inset);
        color: var(--dsw-alias-label-primary);
      }
      .dtf-page-head {
        flex: none;
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 12px;
        width: 100%;
        max-width: 960px;
        margin: 0 auto;
        padding: 28px 0 10px;
      }
      .dtf-page-head-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .dtf-page-title { margin: 0; font-size: 22px; line-height: 30px; font-weight: 600; }
      .dtf-page-summary { margin: 2px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
      .dtf-page-actions { display: flex; align-items: center; gap: 8px; flex: none; }
      .dtf-page-body {
        flex: 1 1 auto;
        min-height: 0;
        width: 100%;
        max-width: 960px;
        margin: 0 auto;
        padding: 6px 0 48px;
        display: flex;
        flex-direction: column;
        gap: 16px;
        overflow-x: hidden;
        overflow-y: auto;
        box-sizing: border-box;
      }
      .dtf-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px;
        border: 0.5px solid var(--dsw-alias-border-l1);
        border-radius: var(--dsw-radius-xl, 12px);
        background: var(--dsw-alias-bg-layer-1);
      }
      .dtf-card-title { margin: 0; font-size: 13px; line-height: 20px; font-weight: 600; }
      .dtf-page-groups { display: flex; flex-direction: column; gap: 12px; }
      .dtf-page .dtf-group {
        gap: 4px;
        padding: 6px 12px 8px;
        border: 0.5px solid var(--dsw-alias-border-l1);
        border-radius: var(--dsw-radius-xl, 12px);
        background: var(--dsw-alias-bg-layer-1);
      }
      .dtf-page .dtf-group-head { padding: 4px 2px; }
      .dtf-page .dtf-form { gap: 8px; }
      .dtf-page .dtf-form-project { flex-wrap: nowrap; }
      .dtf-datalist-mark { display: none; }
    `

    /**
     * Load the registry frame for one surface; polls while the surface is open.
     * @param {string} sessionId - the session whose project ranks first, `''` on the global page.
     * @param {boolean} active - open/visible surface: faster cadence and an immediate refresh.
     */
    function useFrame(sessionId, active) {
      const cacheKey = sessionId
      const [frame, setFrame] = React.useState(() => CACHE.get(cacheKey) ?? null)
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState(null)
      const mounted = React.useRef(true)
      const sequence = React.useRef(0)

      const load = React.useCallback(async (quiet) => {
        const mine = ++sequence.current
        if (!quiet) setLoading(true)
        try {
          const query = sessionId === '' ? '' : `?sessionId=${encodeURIComponent(sessionId)}`
          const response = await fetch(`${ROUTE}/state${query}`, { credentials: 'same-origin', cache: 'no-store' })
          const value = await readJson(response)
          // A slower earlier response must not overwrite a newer frame.
          if (mine !== sequence.current) return
          CACHE.set(cacheKey, value)
          if (!mounted.current) return
          setFrame(value)
          setError(null)
        } catch (failure) {
          if (mine !== sequence.current) return
          if (mounted.current) setError(messageOf(failure))
        } finally {
          if (mounted.current && !quiet && mine === sequence.current) setLoading(false)
        }
      }, [cacheKey, sessionId])

      React.useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      React.useEffect(() => { void load(true) }, [load])

      React.useEffect(() => {
        if (active) void load(true)
        const timer = setInterval(() => { void load(true) }, active ? REFRESH_OPEN_MS : REFRESH_IDLE_MS)
        return () => { clearInterval(timer) }
      }, [active, load])

      return { frame, loading, error, load, mounted }
    }

    /** Projects after the scope filter: only the open session's project, or everything. */
    function scopedProjects(frame, scope) {
      const projects = Array.isArray(frame?.projects) ? frame.projects : []
      if (scope !== 'project') return projects
      const current = frame?.currentProject?.path
      if (typeof current !== 'string' || current === '') return projects
      return projects.filter(group => group.project === current)
    }

    /** Totals of the rows actually shown. */
    function totalsOf(projects) {
      let files = 0
      for (const group of projects) files += Array.isArray(group.files) ? group.files.length : 0
      return { files, projects: projects.length }
    }

    /**
     * One collapsible project group.
     * @param {any} group - frame project group.
     * @param {{ currentPath: string | null, collapsed: Set<string>, onToggle: (project: string) => void, renderRow: (file: any) => any, t: Function }} options
     */
    function projectGroup(group, options) {
      const { currentPath, collapsed, onToggle, renderRow, t } = options
      const isCurrent = currentPath !== null && group.project === currentPath
      const rows = Array.isArray(group.files) ? group.files : []
      const expanded = !collapsed.has(group.project)
      return h('div', { className: 'dtf-group', key: `group:${group.project}` },
        h('button', {
          type: 'button',
          className: 'dtf-group-head',
          'aria-expanded': expanded ? 'true' : 'false',
          title: t('groupToggle', { project: group.project }),
          onClick: () => { onToggle(group.project) },
        },
          h('span', { className: expanded ? 'dtf-chevron dtf-chevron-open' : 'dtf-chevron', 'aria-hidden': 'true' }, CHEVRON),
          h('span', { className: 'dtf-group-name' }, group.name === undefined || group.name === '' ? group.project : group.name),
          h('span', { className: 'dtf-group-count' }, t('groupCount', { count: rows.length })),
          isCurrent ? h('span', { className: 'dtf-group-tag' }, t('currentProject')) : null,
          h('span', { className: 'dtf-group-path', title: group.project }, group.project),
        ),
        expanded ? h('ul', { className: 'dtf-list', 'aria-label': group.project }, rows.map(renderRow)) : null,
      )
    }

    /**
     * One mark row; the surface supplies its action buttons.
     * @param {any} file - frame file row.
     * @param {{ actions: any[], warning: string | null, t: Function }} options
     */
    function fileRow(file, options) {
      const { actions, warning, t } = options
      return h('li', { className: 'dtf-row', key: `file:${file.id}` },
        h('div', { className: 'dtf-row-main' },
          h('span', { className: 'dtf-path', title: file.path }, file.display === undefined || file.display === '' ? file.path : file.display),
          h('span', { className: 'dtf-row-meta' },
            file.note === undefined || file.note === '' ? null : h('span', { className: 'dtf-note' }, file.note),
            h('span', { className: `dtf-chip dtf-chip-${file.source === 'user' ? 'user' : 'ai'}` },
              file.source === 'user' ? t('sourceUser') : t('sourceAi')),
            file.exists === false ? h('span', { className: 'dtf-chip dtf-chip-warn' }, t('missing')) : null,
            h('span', { className: 'dtf-time' }, formatTime(file.updatedAt)),
            warning === null || warning === undefined ? null : h('span', { className: 'dtf-inline-warn', role: 'alert' }, warning),
          ),
        ),
        h('div', { className: 'dtf-row-actions' }, ...actions),
      )
    }

    /**
     * Per-row action buttons shared by both surfaces.
     * @param {{ file: any, busy: boolean, confirming: boolean, extra: any[] | null, onConfirm: Function, onKeep: Function, onDelete: Function, t: Function }} options
     */
    function rowActions(options) {
      const { file, busy, confirming, extra, onConfirm, onKeep, onDelete, t } = options
      const actions = extra === null ? [] : [...extra]
      actions.push(h('button', {
        key: 'keep',
        type: 'button',
        className: 'dtf-action',
        title: t('keepAria', { path: file.path }),
        'aria-label': t('keepAria', { path: file.path }),
        onClick: () => { onKeep(file) },
        disabled: busy,
      }, t('keep')))
      if (confirming) {
        actions.push(h('button', {
          key: 'confirm',
          type: 'button',
          className: 'dtf-action dtf-danger',
          'aria-label': t('deleteConfirmAria', { path: file.path }),
          onClick: () => { onConfirm(file) },
          disabled: busy,
        }, t('deleteConfirm')))
        actions.push(h('button', {
          key: 'cancel',
          type: 'button',
          className: 'dtf-action',
          onClick: () => { onDelete(file, 'cancel') },
        }, t('deleteCancel')))
      } else {
        actions.push(h('button', {
          key: 'delete',
          type: 'button',
          className: 'dtf-action',
          title: t('deleteWarning'),
          'aria-label': t('deleteAria', { path: file.path }),
          onClick: () => { onDelete(file, 'ask') },
          disabled: busy,
        }, t('delete')))
      }
      return actions
    }

    /**
     * Build the composer dock entry (trigger pill + portaled popover).
     * @param {{ t: Function, openPage: () => void }} surface
     */
    function createDock(surface) {
      const { t, openPage } = surface
      return function TempFilesDock(props) {
        const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
        const inputActions = props?.inputActions
        const panelId = `dtf-panel-${sessionId === '' ? 'session' : sessionId}`

        const [open, setOpen] = React.useState(props?.defaultOpen === true)
        const [anchorName] = React.useState(() => {
          ANCHOR_SEQ += 1
          return `--dtf-anchor-${ANCHOR_SEQ}`
        })
        const [scope, setScope] = React.useState('project')
        const [collapsed, setCollapsed] = React.useState(() => new Set())
        const [draftPath, setDraftPath] = React.useState('')
        const [draftNote, setDraftNote] = React.useState('')
        const [busy, setBusy] = React.useState(null)
        const [notice, setNotice] = React.useState(null)
        const [confirming, setConfirming] = React.useState(null)
        const triggerRef = React.useRef(null)
        const panelRef = React.useRef(null)

        const { frame, loading, error, load, mounted } = useFrame(sessionId, open)

        const anyBusy = busy !== null
        const currentPath = typeof frame?.currentProject?.path === 'string' ? frame.currentProject.path : null
        const effectiveScope = currentPath === null ? 'all' : scope
        const projects = scopedProjects(frame, effectiveScope)
        const totals = totalsOf(projects)

        React.useEffect(() => {
          if (!open) return undefined
          const onPointerDown = event => {
            const panel = panelRef.current
            const trigger = triggerRef.current
            if (panel !== null && panel.contains(event.target)) return
            if (trigger !== null && trigger.contains(event.target)) return
            setOpen(false)
            setConfirming(null)
          }
          const onKeyDown = event => {
            if (event.key !== 'Escape') return
            setOpen(false)
            setConfirming(null)
            triggerRef.current?.focus?.()
          }
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [open])

        React.useEffect(() => {
          if (!open) return
          panelRef.current?.focus?.({ preventScroll: true })
        }, [open])

        const toggleGroup = project => {
          setCollapsed(previous => {
            const next = new Set(previous)
            if (next.has(project)) next.delete(project)
            else next.add(project)
            return next
          })
        }

        const mark = async () => {
          const target = draftPath.trim()
          if (target === '') {
            setNotice({ tone: 'error', text: t('pathRequired') })
            return
          }
          setBusy('mark')
          setNotice(null)
          try {
            await postJson('mark', { path: target, note: draftNote.trim(), sessionId })
            if (!mounted.current) return
            setDraftPath('')
            setDraftNote('')
            setNotice({ tone: 'ok', text: t('marked') })
            await load(true)
          } catch (failure) {
            if (mounted.current) setNotice({ tone: 'error', text: failureText(t, failure, 'markFailed') })
          } finally {
            if (mounted.current) setBusy(null)
          }
        }

        const resolve = async (file, action) => {
          if (file === null || typeof file?.id !== 'string') return
          setBusy(`resolve:${file.id}`)
          setNotice(null)
          try {
            // The session's policy authorizes the delete; without it the Host can
            // only fall back to the profile default.
            const value = await postJson('resolve', { ids: [file.id], action, sessionId })
            if (!mounted.current) return
            setNotice(resolveNotice(t, value, [file.id], action))
            await load(true)
          } catch (failure) {
            if (!mounted.current) return
            setNotice({ tone: 'error', text: failureText(t, failure, action === 'keep' ? 'keepFailed' : 'resolveFailed') })
          } finally {
            if (mounted.current) setBusy(null)
          }
        }

        const reference = file => {
          const text = String(file?.path ?? '')
          if (text === '') return
          try {
            if (inputActions !== undefined && typeof inputActions.captureInsertion === 'function'
              && typeof inputActions.insertText === 'function') {
              const span = inputActions.captureInsertion()
              if (inputActions.insertText(`${text} `, span) === true) {
                setNotice({ tone: 'ok', text: t('referenced') })
                return
              }
            }
          } catch {
            /* fall through to the clipboard */
          }
          copyPath(text, ok => {
            if (!mounted.current) return
            setNotice({ tone: ok ? 'ok' : 'info', text: ok ? t('copied') : text })
          })
        }

        const renderRow = file => {
          const rowBusy = busy === `resolve:${file.id}`
          return fileRow(file, {
            t,
            warning: confirming === file.id ? t('deleteWarning') : null,
            actions: rowActions({
              file,
              busy: anyBusy,
              confirming: confirming === file.id,
              extra: [h('button', {
                key: 'reference',
                type: 'button',
                className: 'dtf-action',
                title: t('referenceAria', { path: file.path }),
                'aria-label': t('referenceAria', { path: file.path }),
                onClick: () => { reference(file) },
                disabled: rowBusy,
              }, t('reference'))],
              onConfirm: row => { setConfirming(null); void resolve(row, 'delete') },
              onKeep: row => { void resolve(row, 'keep') },
              onDelete: (row, mode) => {
                if (mode === 'ask') setConfirming(row.id)
                else setConfirming(null)
              },
              t,
            }),
          })
        }

        const empty = effectiveScope === 'all'
          ? h('div', { className: 'dtf-empty' },
            h('p', { className: 'dtf-empty-title' }, t('emptyAll')),
            h('p', { className: 'dtf-hint' }, t('emptyAllHint')))
          : h('div', { className: 'dtf-empty' },
            h('p', { className: 'dtf-empty-title' }, t('empty')),
            h('p', { className: 'dtf-hint' }, t('emptyHint')))

        const storePath = frame?.environment?.storePath
        const body = []
        if (projects.length > 0) {
          body.push(h('div', { className: 'dtf-groups', key: 'groups' }, projects.map(group => projectGroup(group, {
            currentPath,
            collapsed,
            onToggle: toggleGroup,
            renderRow,
            t,
          }))))
        } else if (error !== null && frame === null) {
          body.push(null)
        } else if (loading && frame === null) {
          body.push(h('p', { className: 'dtf-hint', key: 'loading' }, t('loading')))
        } else {
          body.push(h('div', { key: 'empty' }, empty))
        }

        const panel = h('section', {
          className: 'dtf-panel',
          id: panelId,
          key: 'panel',
          ref: panelRef,
          tabIndex: -1,
          role: 'dialog',
          'aria-label': t('panelLabel'),
          style: { positionAnchor: anchorName },
        },
          h('div', { className: 'dtf-pin', key: 'pin' },
            h('div', { className: 'dtf-head' },
              h('div', { className: 'dtf-head-text' },
                h('span', { className: 'dtf-title' }, t('title')),
                h('span', { className: 'dtf-summary' }, totals.files === 0
                  ? t('summaryEmpty')
                  : t('summary', {
                    files: totals.files,
                    fs: plural(totals.files),
                    projects: totals.projects,
                    ps: plural(totals.projects),
                  })),
              ),
              h('div', { className: 'dtf-head-actions' },
                h('button', {
                  type: 'button',
                  className: 'dtf-link',
                  onClick: () => { void load(false) },
                  disabled: loading,
                }, loading ? t('loading') : t('refresh')),
                h('button', {
                  type: 'button',
                  className: 'dtf-link',
                  onClick: () => { setOpen(false); setConfirming(null); setNotice(null) },
                }, t('collapse')),
              ),
            ),
            currentPath === null ? null : h('div', { className: 'dtf-scope', role: 'group', 'aria-label': t('scopeLabel') },
              h('button', {
                type: 'button',
                className: 'dtf-scope-btn',
                'aria-pressed': scope === 'project' ? 'true' : 'false',
                onClick: () => { setScope('project') },
              }, t('scopeCurrent')),
              h('button', {
                type: 'button',
                className: 'dtf-scope-btn',
                'aria-pressed': scope === 'all' ? 'true' : 'false',
                onClick: () => { setScope('all') },
              }, t('scopeAll')),
            ),
            h('p', { className: 'dtf-hint' }, t('intro')),
            h('div', { className: 'dtf-form' },
              h('span', { className: 'dtf-form-label', key: 'label' }, t('manualLabel')),
              h('input', {
                className: 'dtf-input dtf-grow',
                type: 'text',
                value: draftPath,
                placeholder: t('pathPlaceholder'),
                'aria-label': t('pathPlaceholder'),
                spellCheck: false,
                disabled: anyBusy,
                onChange: event => { setDraftPath(event.target.value) },
                onKeyDown: event => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  void mark()
                },
              }),
              h('input', {
                className: 'dtf-input dtf-slim',
                type: 'text',
                value: draftNote,
                placeholder: t('notePlaceholder'),
                'aria-label': t('notePlaceholder'),
                disabled: anyBusy,
                onChange: event => { setDraftNote(event.target.value) },
              }),
              h('button', {
                type: 'button',
                className: 'dtf-primary',
                onClick: () => { void mark() },
                disabled: anyBusy,
              }, busy === 'mark' ? t('marking') : t('markButton')),
            ),
            notice === null
              ? null
              : h('p', { className: `dtf-notice dtf-notice-${notice.tone}`, role: 'status', 'aria-live': 'polite' }, notice.text),
            error === null
              ? null
              : h('p', { className: 'dtf-notice dtf-notice-error', role: 'status' },
                t('loadFailed', { message: error }),
                ' ',
                h('button', { type: 'button', className: 'dtf-link', onClick: () => { void load(false) } }, t('retry')),
              ),
          ),
          h('div', { className: 'dtf-scroll', key: 'scroll' }, ...body),
          h('div', { className: 'dtf-foot', key: 'foot' },
            h('button', { type: 'button', className: 'dtf-link', onClick: () => { setOpen(false); openPage() } }, t('openPage')),
            h('span', { className: 'dtf-foot-hint', title: typeof storePath === 'string' ? storePath : undefined }, t('storeHintShort')),
          ),
        )

        return h('div', { className: 'dtf-root', ref: triggerRef, style: { anchorName } },
          h('style', { key: 'style' }, CSS),
          h('button', {
            type: 'button',
            className: 'dtf-trigger',
            'aria-expanded': open ? 'true' : 'false',
            'aria-haspopup': 'dialog',
            ...(open ? { 'aria-controls': panelId } : {}),
            title: t('triggerTitle'),
            onClick: () => {
              setOpen(value => !value)
              setConfirming(null)
              setNotice(null)
            },
          },
            TRIGGER_ICON,
            h('span', { className: 'dtf-trigger-label' }, t('trigger')),
            (frame?.totals?.files ?? 0) > 0 ? h('span', { className: 'dtf-count' }, `· ${frame.totals.files}`) : null,
          ),
          // Portaled to the body: a fixed popover inside the docked composer
          // would be clipped or push the composer taller.
          open ? ReactDOM.createPortal(panel, document.body) : null,
        )
      }
    }

    /**
     * Build the global page: every mark on this machine, grouped by project.
     * @param {{ t: Function }} surface
     */
    function createPage(surface) {
      const { t } = surface
      return function TempFilesPage() {
        const [collapsed, setCollapsed] = React.useState(() => new Set())
        const [draftPath, setDraftPath] = React.useState('')
        const [draftNote, setDraftNote] = React.useState('')
        const [draftProject, setDraftProject] = React.useState('')
        const [projectEdited, setProjectEdited] = React.useState(false)
        const [busy, setBusy] = React.useState(null)
        const [notice, setNotice] = React.useState(null)
        const [confirming, setConfirming] = React.useState(null)
        const datalistId = React.useState(() => {
          ANCHOR_SEQ += 1
          return `dtf-projects-${ANCHOR_SEQ}`
        })[0]

        const { frame, loading, error, load, mounted } = useFrame('', true)

        const anyBusy = busy !== null
        const projects = Array.isArray(frame?.projects) ? frame.projects : []
        const totals = totalsOf(projects)

        // Offer the most recent project directory until the user types their own.
        React.useEffect(() => {
          if (projectEdited) return
          const first = projects.length > 0 ? projects[0].project : ''
          if (first !== '') setDraftProject(first)
        }, [frame, projectEdited])

        const toggleGroup = project => {
          setCollapsed(previous => {
            const next = new Set(previous)
            if (next.has(project)) next.delete(project)
            else next.add(project)
            return next
          })
        }

        const mark = async () => {
          const target = draftPath.trim()
          const project = draftProject.trim()
          if (target === '') {
            setNotice({ tone: 'error', text: t('pathRequired') })
            return
          }
          if (project === '') {
            setNotice({ tone: 'error', text: t('projectRequired') })
            return
          }
          setBusy('mark')
          setNotice(null)
          try {
            await postJson('mark', { path: target, note: draftNote.trim(), project })
            if (!mounted.current) return
            setDraftPath('')
            setDraftNote('')
            setNotice({ tone: 'ok', text: t('marked') })
            await load(true)
          } catch (failure) {
            if (mounted.current) setNotice({ tone: 'error', text: failureText(t, failure, 'markFailed') })
          } finally {
            if (mounted.current) setBusy(null)
          }
        }

        const resolve = async (file, action) => {
          if (file === null || typeof file?.id !== 'string') return
          setBusy(`resolve:${file.id}`)
          setNotice(null)
          try {
            const value = await postJson('resolve', { ids: [file.id], action })
            if (!mounted.current) return
            setNotice(resolveNotice(t, value, [file.id], action))
            await load(true)
          } catch (failure) {
            if (!mounted.current) return
            setNotice({ tone: 'error', text: failureText(t, failure, action === 'keep' ? 'keepFailed' : 'resolveFailed') })
          } finally {
            if (mounted.current) setBusy(null)
          }
        }

        const copy = file => {
          copyPath(String(file?.path ?? ''), ok => {
            if (!mounted.current) return
            setNotice({ tone: ok ? 'ok' : 'error', text: ok ? t('copied') : t('copyFailed') })
          })
        }

        const renderRow = file => fileRow(file, {
          t,
          warning: confirming === file.id ? t('deleteWarning') : null,
          actions: rowActions({
            file,
            busy: anyBusy,
            confirming: confirming === file.id,
            extra: [h('button', {
              key: 'copy',
              type: 'button',
              className: 'dtf-action',
              title: t('copyAria', { path: file.path }),
              'aria-label': t('copyAria', { path: file.path }),
              onClick: () => { copy(file) },
              disabled: anyBusy,
            }, t('copy'))],
            onConfirm: row => { setConfirming(null); void resolve(row, 'delete') },
            onKeep: row => { void resolve(row, 'keep') },
            onDelete: (row, mode) => {
              if (mode === 'ask') setConfirming(row.id)
              else setConfirming(null)
            },
            t,
          }),
        })

        const body = []
        if (projects.length > 0) {
          body.push(h('div', { className: 'dtf-page-groups', key: 'groups' }, projects.map(group => projectGroup(group, {
            currentPath: null,
            collapsed,
            onToggle: toggleGroup,
            renderRow,
            t,
          }))))
        } else if (error !== null && frame === null) {
          body.push(null)
        } else if (loading && frame === null) {
          body.push(h('p', { className: 'dtf-hint', key: 'loading' }, t('loading')))
        } else {
          body.push(h('div', { className: 'dtf-card', key: 'empty' },
            h('p', { className: 'dtf-empty-title' }, t('emptyAll')),
            h('p', { className: 'dtf-hint' }, t('emptyAllHint')),
          ))
        }

        return h('div', { className: 'dtf-page' },
          h('style', { key: 'style' }, CSS),
          h('div', { className: 'dtf-page-head' },
            h('div', { className: 'dtf-page-head-text' },
              h('h2', { className: 'dtf-page-title' }, t('pageTitle')),
              h('p', { className: 'dtf-page-summary' }, totals.files === 0
                ? t('pageSummary')
                : `${t('pageSummary')} · ${t('summary', {
                  files: totals.files,
                  fs: plural(totals.files),
                  projects: totals.projects,
                  ps: plural(totals.projects),
                })}`),
            ),
            h('div', { className: 'dtf-page-actions' },
              h('button', {
                type: 'button',
                className: 'dtf-link',
                onClick: () => { void load(false) },
                disabled: loading,
              }, loading ? t('loading') : t('refresh')),
            ),
          ),
          h('div', { className: 'dtf-page-body' },
            h('section', { className: 'dtf-card', 'aria-label': t('manualLabel') },
              h('h3', { className: 'dtf-card-title' }, t('manualLabel')),
              h('p', { className: 'dtf-hint' }, t('pageIntro')),
              h('div', { className: 'dtf-form' },
                h('input', {
                  className: 'dtf-input dtf-grow',
                  type: 'text',
                  value: draftPath,
                  placeholder: t('pagePathPlaceholder'),
                  'aria-label': t('pathPlaceholder'),
                  spellCheck: false,
                  disabled: anyBusy,
                  onChange: event => { setDraftPath(event.target.value) },
                  onKeyDown: event => {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    void mark()
                  },
                }),
                h('input', {
                  className: 'dtf-input dtf-slim',
                  type: 'text',
                  value: draftNote,
                  placeholder: t('notePlaceholder'),
                  'aria-label': t('notePlaceholder'),
                  disabled: anyBusy,
                  onChange: event => { setDraftNote(event.target.value) },
                }),
                h('button', {
                  type: 'button',
                  className: 'dtf-primary',
                  onClick: () => { void mark() },
                  disabled: anyBusy,
                }, busy === 'mark' ? t('marking') : t('markButton')),
              ),
              h('div', { className: 'dtf-form dtf-form-project' },
                h('span', { className: 'dtf-form-label', key: 'project-label' }, t('projectField')),
                h('input', {
                  className: 'dtf-input dtf-grow',
                  type: 'text',
                  list: datalistId,
                  value: draftProject,
                  placeholder: t('projectPlaceholder'),
                  'aria-label': t('projectField'),
                  spellCheck: false,
                  disabled: anyBusy,
                  onChange: event => {
                    setProjectEdited(true)
                    setDraftProject(event.target.value)
                  },
                }),
              ),
              h('datalist', { id: datalistId, className: 'dtf-datalist-mark' },
                projects.map(group => h('option', { key: `opt:${group.project}`, value: group.project }, group.name))),
              notice === null
                ? null
                : h('p', { className: `dtf-notice dtf-notice-${notice.tone}`, role: 'status', 'aria-live': 'polite' }, notice.text),
              error === null
                ? null
                : h('p', { className: 'dtf-notice dtf-notice-error', role: 'status' },
                  t('loadFailed', { message: error }),
                  ' ',
                  h('button', { type: 'button', className: 'dtf-link', onClick: () => { void load(false) } }, t('retry')),
                ),
            ),
            ...body,
            frame?.environment?.storePath === undefined
              ? null
              : h('p', { className: 'dtf-footer' }, t('storeHint', { path: frame.environment.storePath })),
          ),
        )
      }
    }

    /**
     * Browser plugin: dictionaries, the dock entry, the sidebar panel entry and
     * the global page.
     * @param {any} ctx - the browser plugin context.
     */
    function apply(ctx) {
      const locale = ctx.get('locale')
      let translate = (key, values) => fill(DICTIONARY.en[key] ?? key, values)
      if (locale !== undefined && typeof locale.register === 'function' && typeof locale.bind === 'function') {
        ctx.effect(() => {
          const disposers = Object.entries(DICTIONARY).map(([localeId, dict]) => locale.register(NS, localeId, dict))
          return () => { for (const dispose of disposers) dispose() }
        }, 'temp-files: dictionaries')
        translate = (key, values) => {
          const bound = locale.bind(NS)(key)
          const template = typeof bound === 'string' && bound !== '' && bound !== key ? bound : (DICTIONARY.en[key] ?? key)
          return fill(template, values)
        }
      }

      const layout = ctx.get('layout')
      const openPage = () => {
        try {
          layout?.selectPanel?.(PANEL_ID)
        } catch {
          /* the page is not registered in this composition */
        }
      }

      const Dock = createDock({ t: translate, openPage })
      const Page = createPage({ t: translate })

      ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
        name: 'conversation.composer.dock',
        id: PANEL_ID,
        order: 20,
        label: () => translate('trigger'),
      }, Dock)), 'temp-files: composer dock')

      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 10,
        label: () => translate('trigger'),
        locale: NS,
      }, PanelIcon)), 'temp-files: sidebar panel entry')

      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, Page)), 'temp-files: global page')
    }

    const DICTIONARY = { en, zh }

    return {
      inject: ['slots', 'locale'],
      apply,
      /** Test seam: the display cache both surfaces start from. */
      __cache: CACHE,
    }
  },
})
