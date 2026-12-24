import React from 'react'
import * as Select from '@radix-ui/react-select'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'

const all = 'all'
const itemPrefix = 'option:'

function MenuOption({ value, children }) {
  return <Select.Item className="filter-option" value={value}>
    <Select.ItemText>{children}</Select.ItemText>
    <Select.ItemIndicator><Check size={15} /></Select.ItemIndicator>
  </Select.Item>
}

export function SelectMenu({ label, items, value, onChange, field = false, filtered = false, title, displayValue }) {
  return <Select.Root value={value} onValueChange={onChange}>
    <Select.Trigger className={field ? 'field-trigger' : 'filter-trigger'} aria-label={label}
      data-filtered={filtered ? '' : undefined} title={title}>
      <span className="filter-value">{displayValue ?? <Select.Value />}</span>
      <Select.Icon asChild><ChevronDown size={13} /></Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content className={'filter-menu' + (field ? ' field-menu' : '')} position="popper" align="start" sideOffset={6} collisionPadding={12}>
        <Select.ScrollUpButton className="filter-scroll"><ChevronUp size={14} /></Select.ScrollUpButton>
        <Select.Viewport className="filter-viewport">
          {items.map(([id, text]) => <MenuOption value={id} key={id}>{text}</MenuOption>)}
        </Select.Viewport>
        <Select.ScrollDownButton className="filter-scroll"><ChevronDown size={14} /></Select.ScrollDownButton>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}

export function FilterSelect({ label, shortLabel, allLabel, items, value, onChange }) {
  const options = [[all, allLabel], ...items.filter(Boolean).map((item) => [itemPrefix + item, item])]
  return <SelectMenu label={label} items={options} value={value ? itemPrefix + value : all}
    displayValue={value || shortLabel || allLabel}
    filtered={Boolean(value)} title={value || undefined}
    onChange={(next) => onChange(next === all ? '' : next.slice(itemPrefix.length))} />
}
