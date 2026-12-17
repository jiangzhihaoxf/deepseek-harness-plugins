/**
 * React slot adapter for the v4 workbench.
 *
 * The workbench itself is an imperative, dependency-free controller (the same
 * architecture as the approved standalone prototype) mounted inside a ref.
 * React owns the slot lifecycle; the controller owns only its own subtree and
 * removes every document listener/timer when the user switches to config.
 */
import { mountWorkbench } from './workbench-runtime.js'

export function WorkbenchView(props) {
  const h = props.h
  const React = props.React
  const hostRef = React.useRef(null)
  const latest = React.useRef(props)
  latest.current = props

  React.useEffect(() => {
    const node = hostRef.current
    if (!node) return undefined
    let destroy = () => {}
    try {
      destroy = mountWorkbench(node, {
        rpc: props.rpc,
        openSession: sessionId => {
          const current = latest.current
          return typeof current.openSession === 'function' ? current.openSession(sessionId) : false
        },
        onOpenFullConfig: section => {
          const current = latest.current
          if (typeof current.setView === 'function') current.setView('config', section || 'scene')
        },
      })
    } catch (error) {
      // A failed controller boot must not take down the host React tree.
      const message = error && typeof error.message === 'string' ? error.message : String(error)
      node.textContent = `工作台初始化失败：${message}`
      node.setAttribute('role', 'alert')
    }
    return () => { try { destroy() } catch { /* already disposed */ } }
  }, [props.rpc])

  return h('div', { ref: hostRef, className: 'xt-root xta-root', 'data-plugin-view': 'workbench' })
}
