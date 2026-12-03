import type {Context} from './shared';

export type ManualImportControl = {dirty: () => boolean; discard: () => void; saved: () => void};
export type ManualImportProps = {
  c: Context;
  disabled: boolean;
  confirmed: boolean;
  onInvalidate: () => void;
  onPreview: (csv: string) => Promise<void>;
  onControl: (control: ManualImportControl) => void;
  onNew: () => void;
};

export function importDecimal(value: string) {
  if (!/^\d+(?:[.,]\d{1,9})?$/.test(value) || value.length > 32) return null;
  const canonical = value.replace(',', '.');
  const [whole, fraction = ''] = canonical.split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  if (digits.length > 13 || digits.length === 13 &&
      (digits > '1000000000000' || digits === '1000000000000' && /[1-9]/.test(fraction))) return null;
  return canonical;
}
