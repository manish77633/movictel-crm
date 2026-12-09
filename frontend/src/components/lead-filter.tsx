'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, type LucideIcon } from 'lucide-react'

type FilterOption = { value: string; label: string; icon?: LucideIcon }

export function LeadFilter({
  label,
  accessibleLabel,
  icon: Icon,
  value,
  options,
  renderOption,
  onChange,
  showValue = false,
}: {
  label: string
  accessibleLabel: string
  icon: LucideIcon
  value: string
  options: FilterOption[]
  renderOption?: (option: FilterOption) => ReactNode
  onChange: (value: string) => void
  showValue?: boolean
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const selected = options.find((option) => option.value === value)

  useEffect(() => {
    if (!open) return
    function closeOnMove(event: Event) {
      if (event.target instanceof Node && popover.current?.contains(event.target)) return
      popover.current?.hidePopover()
    }
    window.addEventListener('resize', closeOnMove)
    window.addEventListener('scroll', closeOnMove, true)
    return () => {
      window.removeEventListener('resize', closeOnMove)
      window.removeEventListener('scroll', closeOnMove, true)
    }
  }, [open])

  function toggle() {
    const menu = popover.current
    const button = trigger.current
    if (!menu || !button) return
    if (menu.matches(':popover-open')) {
      menu.hidePopover()
      return
    }
    const rect = button.getBoundingClientRect()
    const width = Math.min(window.innerWidth - 24, Math.max(250, rect.width))
    const above = rect.top
    const below = window.innerHeight - rect.bottom
    const flip = below < 260 && above > below
    menu.style.width = width + 'px'
    menu.style.left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)) + 'px'
    menu.style.top = flip ? 'auto' : rect.bottom + 8 + 'px'
    menu.style.bottom = flip ? window.innerHeight - rect.top + 8 + 'px' : 'auto'
    menu.style.maxHeight = Math.max(52, Math.min(320, (flip ? above : below) - 20)) + 'px'
    menu.showPopover()
    ;(
      menu.querySelector<HTMLButtonElement>('[aria-pressed=true]') ??
      menu.querySelector<HTMLButtonElement>('.crm-filter-option')
    )?.focus()
  }

  return (
    <div className="crm-filter">
      <button
        ref={trigger}
        type="button"
        className="crm-filter-trigger"
        aria-label={selected ? accessibleLabel + ', ' + selected.label : accessibleLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        data-filter-active={value !== options[0]?.value}
        onClick={toggle}
      >
        <Icon size={17} aria-hidden="true" />
        <span>{showValue ? (selected?.label ?? label) : label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <div
        ref={popover}
        id={id}
        className="crm-filter-menu"
        popover="auto"
        role="dialog"
        aria-label={accessibleLabel}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('.crm-filter-option'),
          )
          if (!buttons.length) return
          event.preventDefault()
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
          buttons[next]?.focus()
        }}
      >
        <div className="crm-filter-menu-title">
          <Icon size={15} aria-hidden="true" /> {accessibleLabel}
        </div>
        <ul>
          {options.map((option) => {
            const OptionIcon = option.icon ?? Icon
            return (
              <li key={option.value}>
                <button
                  type="button"
                  className="crm-filter-option"
                  aria-pressed={option.value === value}
                  onClick={() => {
                    onChange(option.value)
                    popover.current?.hidePopover()
                    trigger.current?.focus()
                  }}
                >
                  {renderOption && option.value ? (
                    renderOption(option)
                  ) : (
                    <span>
                      <OptionIcon size={16} aria-hidden="true" /> {option.label}
                    </span>
                  )}
                  {option.value === value && <Check size={16} aria-hidden="true" />}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
