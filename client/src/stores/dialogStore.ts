import { create } from 'zustand';

/**
 * In-app alerts that replace window.confirm / window.prompt (alerts.md).
 * - Specific verb titles instead of "OK" (alerts.md › Buttons).
 * - Destructive actions use the destructive style; Cancel sits on the leading side.
 * - Promise based, so call sites read like the native API:  if (!(await confirmDialog(...))) return;
 */

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface PromptOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  defaultValue?: string;
  placeholder?: string;
  inputLabel?: string;
  maxLength?: number;
}

type DialogRequest =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

interface DialogState {
  current: DialogRequest | null;
  queue: DialogRequest[];
  push: (req: DialogRequest) => void;
  settle: () => void;
}

export const useDialogStore = create<DialogState>((set, get) => ({
  current: null,
  queue: [],
  push: (req) => {
    const { current, queue } = get();
    if (!current) set({ current: req });
    else set({ queue: [...queue, req] });
  },
  settle: () => {
    const [next, ...rest] = get().queue;
    set({ current: next ?? null, queue: rest });
  },
}));

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    useDialogStore.getState().push({ kind: 'confirm', options, resolve });
  });
}

export function promptDialog(options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    useDialogStore.getState().push({ kind: 'prompt', options, resolve });
  });
}
