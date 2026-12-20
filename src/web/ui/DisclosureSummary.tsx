import type { ComponentPropsWithoutRef } from 'react';
import { Icon } from './Icon';

export function DisclosureSummary({ children, ...props }: Omit<ComponentPropsWithoutRef<'summary'>, 'className'>) {
  return <summary {...props} className="disclosure-summary">
    {children}
    <Icon name="ArrowShortBottom" />
  </summary>;
}
