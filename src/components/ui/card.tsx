import * as React from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={twMerge(clsx('rounded-lg border border-gray-800 bg-gray-900 text-gray-100 shadow', className))} {...props} />;
}