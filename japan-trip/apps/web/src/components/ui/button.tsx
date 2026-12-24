import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { LoaderCircle } from 'lucide-react';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { useOnline } from '@/lib/connection';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-navy-900 text-white hover:bg-navy-700',
        accent: 'bg-hinomaru text-white hover:bg-hinomaru-dark',
        outline: 'border bg-white text-navy-900 hover:bg-navy-50',
        ghost: 'text-navy-900 hover:bg-navy-100',
        danger: 'border border-bad/30 bg-white text-bad hover:bg-bad-soft',
      },
      size: { default: 'h-11 px-4 md:h-10', sm: 'h-9 px-3 text-sm', icon: 'size-11 md:size-9' },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  busy?: boolean;
  /** Changes data: disabled while offline. */
  write?: boolean;
  ref?: Ref<HTMLButtonElement>;
}
export function Button({ className, variant, size, asChild, busy, write, disabled, children, type = 'button', ...props }: ButtonProps) {
  const online = useOnline();
  const classes = cn(buttonVariants({ variant, size }), className);
  if (asChild) return <Slot className={classes} {...props}>{children}</Slot>;
  const offline = write && !online;
  return (
    <button type={type} className={classes} disabled={disabled || busy || offline} aria-busy={busy || undefined} title={offline ? 'Connect to the internet to make changes' : undefined} {...props}>
      {busy && <LoaderCircle className="animate-spin" />}
      {children}
    </button>
  );
}
