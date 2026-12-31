import type { PermissionSettings } from '../../pdf/engines/security';

export const PERMISSION_LABELS: [keyof Omit<PermissionSettings, 'printing'>, string][] = [
  ['copying', 'Copy text and images'],
  ['modifying', 'Edit the document'],
  ['annotating', 'Add comments and annotations'],
  ['fillingForms', 'Fill in form fields'],
  ['documentAssembly', 'Insert, rotate or delete pages'],
  ['contentAccessibility', 'Accessibility tools (screen readers)'],
];

/** What a PDF does not allow, in the words that Protect PDF uses to choose it. */
export function notAllowed(permissions: PermissionSettings): string[] {
  const printing = { high: [], low: ['Print in high quality'], none: ['Print'] }[permissions.printing];
  return [...printing, ...PERMISSION_LABELS.filter(([key]) => !permissions[key]).map(([, label]) => label)];
}
