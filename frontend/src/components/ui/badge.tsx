// File: frontend/src/components/ui/badge.tsx
import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', {
  variants: {
    variant: {
      default: 'bg-navy-50 text-navy-800 ring-1 ring-inset ring-navy-200/70',
      outline: 'bg-card text-foreground ring-1 ring-inset ring-border',
      success: 'bg-emerald-50 text-success ring-1 ring-inset ring-emerald-600/15',
      warning: 'bg-amber-50 text-warning ring-1 ring-inset ring-amber-600/20',
      muted: 'bg-muted text-muted-foreground ring-1 ring-inset ring-border',
      destructive: 'bg-red-50 text-destructive ring-1 ring-inset ring-red-600/15',
    },
  },
  defaultVariants: { variant: 'default' },
});

export function Badge({ className, variant, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
