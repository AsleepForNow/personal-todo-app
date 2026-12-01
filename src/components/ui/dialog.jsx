import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { Button } from './button.jsx'

export function Modal({ open, onClose, title, description, taskIcon: TaskIcon, children }) {
  const heading = <>
    <Dialog.Title className="dialog-title">{title}</Dialog.Title>
    <Dialog.Description className="dialog-description">{description}</Dialog.Description>
  </>
  return <Dialog.Root open={open} onOpenChange={(visible) => { if (!visible) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay fixed inset-0 z-40 bg-slate-950/35" />
      <Dialog.Content className={'dialog-content fixed z-50 w-full rounded-3xl border bg-white shadow-2xl ' + (TaskIcon ? 'task-dialog' : 'p-6')}>
        {TaskIcon ? <header className="task-dialog-header">
          <span className="task-dialog-icon"><TaskIcon size={20} aria-hidden /></span>
          <div>{heading}</div>
        </header> : heading}
        <Dialog.Close asChild><Button variant="ghost" size="icon" className="absolute right-3 top-3" aria-label="关闭"><X size={18} /></Button></Dialog.Close>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
