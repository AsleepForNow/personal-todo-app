import { forwardRef } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

const buttonVariants = cva('ui-button inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-semibold disabled:pointer-events-none disabled:opacity-45', {
  variants: {
    variant: {
      default: 'ui-button-primary',
      outline: 'ui-button-outline',
      ghost: 'ui-button-ghost',
      danger: 'bg-rose-700 text-white hover:bg-rose-800'
    },
    size: { default: 'h-10 px-4', sm: 'h-8 px-2.5', icon: 'h-9 w-9' }
  },
  defaultVariants: { variant: 'default', size: 'default' }
})

export const Button = forwardRef(function Button({ asChild, variant, size, className, ...props }, ref) {
  const Component = asChild ? Slot : 'button'
  return <Component className={twMerge(clsx(buttonVariants({ variant, size }), className))} ref={ref} {...props} />
})
