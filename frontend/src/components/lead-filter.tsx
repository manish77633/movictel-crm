'use client'

import { useRef, useState, type ReactNode } from 'react'
import { Check, type LucideIcon } from 'lucide-react'
import { Dialog } from './crm-forms'

type FilterOption = { value: string; label: string }

export function LeadFilter({
  label,
  accessibleLabel,
  icon: Icon,
  value,
  options,
  renderOption,
  onChange,
}: {
  label: string
  accessibleLabel: string
  icon: LucideIcon
  value: string
  options: FilterOption[]
  renderOption?: (option: FilterOption) => ReactNode
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const selected = options.find((option) => option.value === value)
  function close() {
    setOpen(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }

  return (
    <>
      <select
        className="lead-filter-select"
        aria-label={accessibleLabel}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <button
        ref={trigger}
        type="button"
        className="lead-filter-control"
        aria-label={selected ? accessibleLabel + ', ' + selected.label : accessibleLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-filter-active={value !== options[0]?.value}
        onClick={() => setOpen(true)}
      >
        <Icon size={19} aria-hidden="true" />
        {label}
      </button>
      {open && (
        <Dialog title={accessibleLabel} className="lead-filter-sheet" onClose={close}>
          <ul className="lead-filter-options">
            {options.map((option) => (
              <li key={option.value}>
                <button
                  type="button"
                  aria-pressed={option.value === value}
                  onClick={() => {
                    onChange(option.value)
                    close()
                  }}
                >
                  {renderOption ? renderOption(option) : <span>{option.label}</span>}
                  {option.value === value && <Check size={17} aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  )
}
