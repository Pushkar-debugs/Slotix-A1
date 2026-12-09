import React, { createContext, useCallback, useContext } from 'react';
import { Toaster, toast } from 'sonner';

type ToastKind = 'success' | 'error' | 'info';

interface ToastContextValue {
  notify: (message: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/**
 * Stacked dark notifications. `sonner` owns the queue, stacking and dismissal;
 * the legacy `notify(message, kind)` API is kept so no call site changes.
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const notify = useCallback((message: string, kind: ToastKind = 'info') => {
    if (kind === 'success') toast.success(message);
    else if (kind === 'error') toast.error(message);
    else toast(message);
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <Toaster
        theme="dark"
        position="bottom-right"
        closeButton
        visibleToasts={4}
        offset={16}
        gap={10}
        toastOptions={{
          duration: 4200,
          classNames: {
            toast:
              'group !rounded-xl !border !border-white/[0.08] !bg-[#111A1E] !text-[#F2F6F8] !shadow-[0_24px_60px_-32px_rgba(0,0,0,0.95)] !px-4 !py-3 !text-[12.5px]',
            title: '!text-[#F2F6F8] !text-[12.5px] !leading-snug',
            description: '!text-[#8B9BA3]',
            actionButton: '!bg-[#1C2A31] !text-[#F2F6F8]',
            cancelButton: '!bg-[#162228] !text-[#8B9BA3]',
            closeButton:
              '!bg-[#162228] !border-white/[0.08] !text-[#8B9BA3] hover:!text-[#F2F6F8]',
            success: '!border-emerald-500/25',
            error: '!border-rose-500/25',
            icon: '!text-[#1CD4C6]',
          },
        }}
      />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
