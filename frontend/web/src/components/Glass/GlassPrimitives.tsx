import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import styles from './GlassPrimitives.module.css';

export type GlassButtonVariant = 'lens' | 'primary' | 'danger' | 'ghost';
export type GlassButtonSize = 'sm' | 'md' | 'icon';

const VARIANT_CLASS: Record<GlassButtonVariant, string> = {
  lens: styles.variantLens,
  primary: styles.variantPrimary,
  danger: styles.variantDanger,
  ghost: styles.variantGhost,
};

const SIZE_CLASS: Record<GlassButtonSize, string> = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  icon: styles.sizeIcon,
};

const SEG_SIZE_CLASS: Record<'sm' | 'md', string> = {
  sm: styles.segSm,
  md: styles.segMd,
};

interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: GlassButtonVariant;
  size?: GlassButtonSize;
  fullWidth?: boolean;
  active?: boolean;
  children: ReactNode;
}

export function GlassButton({
  variant = 'lens',
  size = 'md',
  fullWidth = false,
  active = false,
  className = '',
  type = 'button',
  children,
  ...rest
}: GlassButtonProps) {
  const classes = [
    styles.btn,
    VARIANT_CLASS[variant],
    SIZE_CLASS[size],
    fullWidth ? styles.fullWidth : '',
    active ? styles.btnActive : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface GlassSegmentedProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  roleMode?: 'tablist' | 'radiogroup';
}

export function GlassSegmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  roleMode = 'radiogroup',
}: GlassSegmentedProps<T>) {
  const activeIndex = Math.max(
    0,
    options.findIndex((item) => item.value === value),
  );
  const count = Math.max(1, options.length);
  const itemRole = roleMode === 'tablist' ? 'tab' : 'radio';

  return (
    <div
      role={roleMode}
      aria-label={ariaLabel}
      className={`${styles.segmented} ${SEG_SIZE_CLASS[size]} ${
        fullWidth ? styles.fullWidth : ''
      }`}
      style={
        {
          '--count': count,
          '--pos': activeIndex,
        } as CSSProperties
      }
    >
      <span className={styles.glider} aria-hidden="true" />
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role={itemRole}
            aria-selected={roleMode === 'tablist' ? selected : undefined}
            aria-checked={roleMode === 'radiogroup' ? selected : undefined}
            className={`${styles.segOption} ${
              selected ? styles.segOptionActive : ''
            }`}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface GlassSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  ariaLabel?: string;
}

export function GlassSwitch({
  checked,
  onChange,
  label,
  ariaLabel,
}: GlassSwitchProps) {
  return (
    <div className={styles.switchWrap}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel ?? label ?? '切换开关'}
        className={`${styles.switchTrack} ${
          checked ? styles.switchTrackOn : ''
        }`}
        onClick={() => onChange(!checked)}
      >
        <span className={styles.switchBubble} aria-hidden="true" />
      </button>
      {label && <span className={styles.switchLabelText}>{label}</span>}
    </div>
  );
}

interface GlassSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  icon: ReactNode;
  clearIcon: ReactNode;
}

export function GlassSearchInput({
  value,
  onChange,
  placeholder = '搜索...',
  ariaLabel = '搜索',
  icon,
  clearIcon,
}: GlassSearchInputProps) {
  return (
    <div className={styles.searchPill}>
      <span className={styles.searchIcon} aria-hidden="true">
        {icon}
      </span>
      <input
        type="search"
        className={styles.searchField}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <button
          type="button"
          className={styles.searchClear}
          aria-label="清空搜索"
          onClick={() => onChange('')}
        >
          {clearIcon}
        </button>
      )}
    </div>
  );
}
