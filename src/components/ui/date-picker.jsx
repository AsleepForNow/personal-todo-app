import { useId, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DayPicker, TZDate } from '@daypicker/react'
import { zhCN } from '@daypicker/react/locale'
import { CalendarDays, ChevronDown } from 'lucide-react'
import { localDay, planningTimeZone } from '../../../server/planning.mjs'
import '@daypicker/react/style.css'

const displayDate = new Intl.DateTimeFormat('zh-Hans', {
  dateStyle: 'long', timeZone: planningTimeZone
})

export default function DeadlinePicker({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const titleId = useId()
  const selectedId = useId()
  const calendar = useRef(null)
  const selected = new TZDate(value + 'T12:00:00Z', planningTimeZone)
  const today = new TZDate(Date.now(), planningTimeZone)

  function choose(date) {
    if (!date) return
    onChange(localDay(date.getTime()).padStart(10, '0'))
    setOpen(false)
  }

  function chooseTomorrow() {
    const next = new TZDate(Date.now(), planningTimeZone)
    next.setDate(next.getDate() + 1)
    choose(next)
  }

  function focusSelectedDay(event) {
    const button = calendar.current?.querySelector('.rdp-day_button[tabindex="0"]')
    if (button) {
      event.preventDefault()
      button.focus({ preventScroll: true })
    }
  }

  return <div className="field task-editor-extra">
    <span id={titleId}>截止日期</span>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="field-trigger date-trigger" aria-labelledby={titleId + ' ' + selectedId}>
          <CalendarDays size={17} aria-hidden />
          <span id={selectedId}>{displayDate.format(selected)}</span>
          <ChevronDown size={15} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={calendar} className="date-calendar" aria-label="选择截止日期" align="start" sideOffset={8}
          collisionPadding={12} onOpenAutoFocus={focusSelectedDay}>
          <DayPicker mode="single" required selected={selected} onSelect={choose} defaultMonth={selected}
            today={today} timeZone={planningTimeZone} locale={zhCN} weekStartsOn={1}
            navLayout="around" fixedWeeks showOutsideDays />
          <div className="date-calendar-shortcuts">
            <button type="button" onClick={() => choose(today)}>今天</button>
            <button type="button" onClick={chooseTomorrow}>明天</button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </div>
}
