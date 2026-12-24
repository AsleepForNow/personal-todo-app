import { forwardRef } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

const buttonVariants = cva('ui-button inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-sm font-semibold disabled:pointer-events-none disabled:opacity-45', {
  variants: {
    variant: {
      default: 'ui-button-primary',
      outline: 'ui-button-outline',
      ghost: 'ui-button-ghost',
      danger: 'bg-[#B91C1C] text-white hover:bg-[#991B1B]'
    },
    size: { default: 'h-9 px-3.5', sm: 'h-8 px-3 text-[13px]', icon: 'h-8 w-8' }
  },
  defaultVariants: { variant: 'default', size: 'default' }
})

export const Button = forwardRef(function Button({ asChild, variant, size, className, ...props }, ref) {
  const Component = asChild ? Slot : 'button'
  return <Component className={twMerge(clsx(buttonVariants({ variant, size }), className))} ref={ref} {...props} />
})
