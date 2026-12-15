import { useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'

export function DeleteButton({ label, title, detail, remove }: {
  label: string; title: string; detail: string; remove(): Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    setBusy(true)
    setError('')
    try { await remove(); setOpen(false) }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось удалить') }
    finally { setBusy(false) }
  }
  return <>
    <Button variant="ghost" size="sm" onClick={() => { setError(''); setOpen(true) }}>{label}</Button>
    {open && <Modal open title={title} description={detail} closeLabel="Закрыть" className="bm-modal"
      onClose={() => { if (!busy) setOpen(false) }} footer={<>
        <Button variant="ghost" autoFocus disabled={busy} onClick={() => setOpen(false)}>Отмена</Button>
        <Button variant="primary" disabled={busy} onClick={() => void confirm()}>{busy ? 'Удаляю…' : 'Удалить'}</Button>
      </>}>
      {error && <p role="alert">{error}</p>}
    </Modal>}
  </>
}
