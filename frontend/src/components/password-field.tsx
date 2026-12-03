'use client'

import { useId, useState, type ComponentPropsWithoutRef } from 'react'
import { Eye, EyeOff } from 'lucide-react'

type PasswordFieldProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'id'> & {
  label: string
}

export function PasswordField({ label, ...input }: PasswordFieldProps) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const action = (visible ? 'Hide ' : 'Show ') + label.toLowerCase()
  return (
    <div className="password-field">
      <label htmlFor={id}>{label}</label>
      <div className="password-control">
        <input {...input} id={id} type={visible ? 'text' : 'password'} />
        <button
          className="icon-button"
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={action}
          title={action}
          disabled={input.disabled}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
    </div>
  )
}
