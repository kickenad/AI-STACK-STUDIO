import { useEffect, useRef, type ReactNode } from 'react';

interface ScrollTabsProps {
  children: ReactNode;
  activeKey?: string;
  ariaLabel?: string;
  /** Bleed to viewport edges on mobile (-mx-4 matches <main> px-4). Set false inside padded cards. */
  bleed?: boolean;
  /** Tailwind gradient 'from' class matching the surface behind the tab bar. */
  fadeFromClass?: string;
  /** Optional class on the outer wrapper (e.g. w-full sm:w-auto). */
  className?: string;
  /** Render the pill track container around children (default true). */
  pillTrack?: boolean;
  /** Optional class on the inner track. */
  trackClassName?: string;
}

export function ScrollTabs({
  children,
  activeKey,
  ariaLabel,
  bleed = true,
  fadeFromClass = 'after:from-[#F8FAFC] dark:after:from-[#0F1115]',
  className = '',
  pillTrack = true,
  trackClassName = ''
}: ScrollTabsProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    const scroller = scrollerRef.current;
    if (!scroller || scroller.scrollWidth <= scroller.clientWidth + 2) return;
    const activeEl = scroller.querySelector<HTMLElement>('[aria-selected="true"], [data-active="true"]');
    if (activeEl) {
      const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      activeEl.scrollIntoView({
        inline: 'center',
        block: 'nearest',
        behavior: reduce ? 'auto' : 'smooth'
      });
    }
  }, [activeKey]);

  return (
    <div
      className={`relative min-w-0 ${
        bleed ? '-mx-4 max-w-[calc(100%+2rem)] sm:mx-0 sm:max-w-full' : 'w-full max-w-full'
      } after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-8 after:bg-gradient-to-l ${fadeFromClass} after:to-transparent lg:after:hidden ${className}`}
    >
      <div
        ref={scrollerRef}
        role="tablist"
        aria-label={ariaLabel}
        className={`flex overflow-x-auto ${bleed ? 'px-4 sm:px-0' : ''} [scrollbar-width:none] [&::-webkit-scrollbar]:hidden snap-x`}
      >
        {pillTrack ? (
          <div
            className={`inline-flex min-w-max items-center gap-1 p-1 bg-slate-100 dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg ${trackClassName}`}
          >
            {children}
          </div>
        ) : (
          <div className={`inline-flex min-w-max items-center gap-1.5 ${trackClassName}`}>{children}</div>
        )}
      </div>
    </div>
  );
}
