import { useEffect, useRef, useState } from 'react'

// Isolated from both document-export CSS and the surrounding Harness layout.
const theme = `
:host{display:flex;min-height:0;flex:1}
#bftAgent,#bftAgent.open{position:static;transform:none;box-sizing:border-box;width:100%;min-width:0;height:100%;border:0;box-shadow:none;background:transparent;color:var(--dsw-alias-label-primary);--ag-fg:var(--dsw-alias-label-primary);--ag-mute:var(--dsw-alias-label-secondary);--ag-soft:var(--dsw-alias-bg-layer-1);--ag-line:var(--dsw-alias-border-l1);--ag-bg:var(--dsw-alias-bg-base,#18181b)}
#bftAgent>header{display:none}
#bftAgent .ag-body{padding:4px 6px 12px;overflow:auto}
#agList{display:flex;flex-direction:column-reverse;gap:18px}
.ag-turn{display:grid;gap:6px;min-width:0}
.ag-prompt{justify-self:end;max-width:86%;padding:7px 12px;background:#264a72;color:#fff;border-radius:14px 14px 4px 14px;white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.ag-receipt{border:1px solid var(--ag-line);border-radius:12px;min-width:0}
.ag-receipt summary{display:flex;align-items:center;gap:8px;padding:8px 11px;list-style:none;cursor:pointer;font-size:12px}
.ag-receipt summary::-webkit-details-marker{display:none}
.ag-receipt summary::after{content:"";width:5px;height:5px;border:solid var(--ag-mute);border-width:0 1px 1px 0;transform:rotate(45deg)}
.ag-receipt[open] summary::after{transform:rotate(225deg)}
.ag-receipt summary:focus-visible,#agSettings:focus-visible{outline:2px solid currentColor;outline-offset:1px}
.ag-receipt time{margin-left:auto;color:var(--ag-mute);font-size:11px}
.ag-report{padding:0 11px 10px;overflow-wrap:anywhere}
#bftAgent .ag-report .ag-txt small{display:block}
#bftAgent .ag-report .ag-origin{display:block}
#bftAgent .ag-report .ag-main{white-space:pre-wrap}
#agSettings{align-self:center;color:var(--ag-mute);text-decoration:none;font-size:17px;padding:2px 4px}
#agSettings:hover{color:var(--ag-fg)}
#bftAgent .ag-review{background:none;padding:0;justify-content:flex-start}
#bftAgent .ag-review span{display:none}
#bftAgent .ag-review button{background:transparent;color:var(--ag-mute);border:1px solid var(--ag-line);border-radius:12px}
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
