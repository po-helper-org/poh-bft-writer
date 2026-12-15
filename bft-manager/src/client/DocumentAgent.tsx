import { useEffect, useRef, useState } from 'react'

// Isolated from both document-export CSS and the surrounding Harness layout.
const theme = `
:host{display:flex;min-height:0;flex:1}
#bftAgent,#bftAgent.open{position:static;transform:none;box-sizing:border-box;width:100%;min-width:0;height:100%;border:0;box-shadow:none;background:transparent;color:var(--dsw-alias-label-primary);--ag-fg:var(--dsw-alias-label-primary);--ag-mute:var(--dsw-alias-label-secondary);--ag-soft:var(--dsw-alias-bg-layer-1);--ag-line:var(--dsw-alias-border-l1);--ag-bg:var(--dsw-alias-bg-base,#18181b)}
#bftAgent header{height:34px;font-size:12px;color:var(--ag-mute)}
#agClose{display:none}
#bftAgent .ag-body{padding:8px;overflow:auto}
#agList{display:flex;flex-direction:column-reverse;gap:10px}
#agList:empty:before{content:"Здесь появятся правки к этому БФТ.";color:var(--ag-mute);padding:8px}
#bftAgent .ag-rev{padding:10px;border:1px solid var(--ag-line);border-radius:12px;background:var(--ag-soft)}
#bftAgent .ag-main{border-radius:10px;padding:6px 9px;background:#264a72;color:#fff;white-space:pre-wrap}
#bftAgent .ag-txt small{margin-top:4px}
#bftAgent .ag-txt{flex:1}
#bftAgent footer{padding:10px 4px;border-top:1px solid var(--ag-line)}
#bftAgent textarea{min-width:0;min-height:38px}
#bftAgent .ag-send:disabled{opacity:.45}
#bftAgent .ag-comment-list .item{padding:6px 0}
#bftAgent .ag-comment-list .where{color:var(--ag-mute)}
#bftAgent .ag-comment-list button{color:var(--ag-mute);background:transparent;border:0;text-decoration:underline;cursor:pointer}
`

export function DocumentAgent({ frame }: { frame: HTMLIFrameElement | null }) {
  const host = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const slot = host.current
    if (!frame || !slot) return
    const mount = () => {
      const doc = frame.contentDocument
      if (!doc) return
      doc.dispatchEvent(new CustomEvent('bft-mount-agent', { detail: slot }))
      setReady(slot.hasAttribute('data-agent-ready'))
    }
    const onReady = (e: MessageEvent) => {
      if (e.source === frame.contentWindow && e.origin === location.origin && e.data?.type === 'bft-agent-ready') mount()
    }
    window.addEventListener('message', onReady)
    frame.addEventListener('load', mount)
    mount()
    return () => {
      frame.removeEventListener('load', mount)
      window.removeEventListener('message', onReady)
    }
  }, [frame])
  return (
    <>
      {!ready && (
        <p className="bm-muted" role="status">
          Подключаю агента документа…
        </p>
      )}
      <div className="bm-agent-slot" ref={host} data-agent-style={theme} />
    </>
  )
}
