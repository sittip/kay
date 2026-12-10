// File: frontend/src/components/ui/badge.tsx
import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', {
  variants: {
    variant: {
      default: 'bg-navy-100 text-navy-800',
      outline: 'border border-border text-foreground',
      success: 'bg-green-50 text-success',
      warning: 'bg-amber-50 text-warning',
      muted: 'bg-muted text-muted-foreground',
      destructive: 'bg-red-50 text-destructive',
    },
  },
  defaultVariants: { variant: 'default' },
});

export function Badge({ className, variant, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
