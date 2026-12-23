// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import type { AppService } from '@/types/system';

/**
 * A mixed drop — some items inside the SUPPORTED_BOOK_EXTS whitelist, some
 * outside — used to import the supported part and swallow the rest without a
 * trace: the exact gap the file-picker path fixed for #5959. The hook has to
 * name what it dropped, on both drop surfaces (tauri drag-drop events carrying
 * host paths, and the web DOM drop carrying File objects).
 */

const isTauriAppPlatform = vi.hoisted(() => vi.fn(() => true));

let tauriDropHandler: ((event: { payload: unknown }) => void) | undefined;

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string, params?: Record<string, string>) =>
    params
      ? Object.entries(params).reduce(
          (acc, [key, value]) => acc.replaceAll(`{{${key}}}`, value),
          text,
        )
      : text,
}));

const searchParamsMap = vi.hoisted(() => new Map<string, string>());
vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => searchParamsMap.get(key) ?? null }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => isTauriAppPlatform(),
}));

vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));

const settingsState = vi.hoisted(() => ({ libraryGroupBy: 'none' }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: settingsState }),
}));

const libraryGroups = vi.hoisted(() => new Map<string, string>());
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: {
    getState: () => ({
      getGroupName: (id: string) => libraryGroups.get(id),
    }),
  },
}));

const isDirectory = vi.hoisted(() =>
  vi.fn<(path: string, kind: string) => Promise<boolean>>(async () => false),
);

const appService = {
  isDirectory,
  isMobile: false,
  hasHaptics: false,
} as unknown as AppService;

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService }),
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
      tauriDropHandler = handler;
      return () => {};
    }),
  }),
}));

const { useDragDropImport } = await import('@/app/library/hooks/useDragDropImport');
const { eventDispatcher } = await import('@/utils/event');

type ToastPayload = { type?: string; message?: string };

const dropTauriPaths = async (paths: string[]) => {
  await act(async () => {
    tauriDropHandler?.({ payload: { type: 'drop', paths } });
  });
};

const dropWebFiles = async (files: File[]) => {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files } });
  await act(async () => {
    document.querySelector('.library-page')!.dispatchEvent(event);
  });
};

const toastPayloads = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter((call) => call[0] === 'toast').map((call) => call[1] as ToastPayload);

describe('useDragDropImport skipped-file toast', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div class="library-page"></div>';
    isTauriAppPlatform.mockReturnValue(true);
    isDirectory.mockReset();
    isDirectory.mockImplementation(async () => false);
    searchParamsMap.clear();
    settingsState.libraryGroupBy = 'none';
    libraryGroups.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    tauriDropHandler = undefined;
  });

  it('names the skipped files of a mixed drop and imports the rest', async () => {
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());
    // .doc stays unsupported; .docx converts to EPUB on import and is accepted.
    await dropTauriPaths(['C:\\Library\\a.epub', 'C:\\Library\\b.exe', 'C:\\Library\\c.doc']);

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        'import-book-files',
        expect.objectContaining({ groupId: '' }),
      ),
    );

    // The import reports them with its own result: a toast of their own was
    // replaced by its success toast (#6991).
    expect(toastPayloads(spy)).toHaveLength(0);
    const importPayload = spy.mock.calls.find((call) => call[0] === 'import-book-files')?.[1] as {
      files: { file?: File; path?: string }[];
      skipped: string[];
    };
    expect(importPayload.files).toEqual([{ file: undefined, path: 'C:\\Library\\a.epub' }]);
    expect(importPayload.skipped).toEqual(['b.exe', 'c.doc']);
  });

  it('names the skipped file of a folder drop once the folder has imported (#6991)', async () => {
    isDirectory.mockImplementation(async (path: string) => path === 'C:\\Library');
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    // The library page imports the folder, then toasts its own result.
    const importFolder = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await eventDispatcher.dispatch('toast', {
        type: 'success',
        message: 'Successfully imported 1 book(s)',
      });
    };
    eventDispatcher.on('import-book-directory', importFolder);
    try {
      renderHook(() => useDragDropImport());
      await dropTauriPaths(['C:\\Library', 'C:\\Library\\notes.xyz']);

      await waitFor(() => expect(toastPayloads(spy)).toHaveLength(2));
      expect(toastPayloads(spy).map(({ type, message }) => [type, message])).toEqual([
        ['success', 'Successfully imported 1 book(s)'],
        ['error', 'Failed to import book(s): notes.xyz'],
      ]);
    } finally {
      eventDispatcher.off('import-book-directory', importFolder);
    }
  });

  // Import runs are serialized: a folder imported after the loose files would
  // toast its result over the one that names the skipped files.
  it('imports the folders of a mixed drop before its loose files, which name the skipped ones', async () => {
    isDirectory.mockImplementation(async (path: string) => path === 'C:\\Library');
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    const order: string[] = [];
    const importFolder = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push('folder');
    };
    const importFiles = async () => {
      order.push('files');
    };
    eventDispatcher.on('import-book-directory', importFolder);
    eventDispatcher.on('import-book-files', importFiles);
    try {
      renderHook(() => useDragDropImport());
      await dropTauriPaths(['C:\\Library', 'C:\\a.epub', 'C:\\notes.xyz']);

      await waitFor(() => expect(order).toEqual(['folder', 'files']));
      const importPayload = spy.mock.calls.find((call) => call[0] === 'import-book-files')?.[1];
      expect(importPayload).toMatchObject({ skipped: ['notes.xyz'] });
      expect(toastPayloads(spy)).toHaveLength(0);
    } finally {
      eventDispatcher.off('import-book-directory', importFolder);
      eventDispatcher.off('import-book-files', importFiles);
    }
  });

  it('keeps the supported-formats hint when nothing in the drop is supported', async () => {
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());
    await dropTauriPaths(['C:\\Library\\b.exe']);

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' })),
    );

    const toasts = toastPayloads(spy);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.message).toContain('No supported files found');
    expect(spy.mock.calls.some((call) => call[0] === 'import-book-files')).toBe(false);
  });

  it('imports a fully supported drop without complaining', async () => {
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());
    await dropTauriPaths(['C:\\Library\\a.epub']);

    await waitFor(() => expect(spy).toHaveBeenCalledWith('import-book-files', expect.anything()));
    expect(toastPayloads(spy)).toHaveLength(0);
  });

  it('names the skipped file when a drop mixes a folder and an unsupported file', async () => {
    isDirectory.mockImplementation(async (path: string) => path === 'C:\\Library');
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());
    await dropTauriPaths(['C:\\Library', 'C:\\Library\\b.prc']);

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        'import-book-directory',
        expect.objectContaining({ path: 'C:\\Library' }),
      ),
    );

    const toasts = toastPayloads(spy);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.message).toBe('Failed to import book(s): b.prc');
    expect(spy.mock.calls.some((call) => call[0] === 'import-book-files')).toBe(false);
  });

  it('names the skipped files of a mixed web drop', async () => {
    isTauriAppPlatform.mockReturnValue(false);
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());
    await dropWebFiles([new File([], 'a.epub'), new File([], 'b.exe')]);

    await waitFor(() => expect(spy).toHaveBeenCalledWith('import-book-files', expect.anything()));

    expect(toastPayloads(spy)).toHaveLength(0);
    const importPayload = spy.mock.calls.find((call) => call[0] === 'import-book-files')?.[1] as {
      files: { file?: File; path?: string }[];
      skipped: string[];
    };
    expect(importPayload.files).toEqual([{ file: expect.any(File), path: undefined }]);
    expect(importPayload.skipped).toEqual(['b.exe']);
  });

  it('passes the current groupId when dropping a folder in Tauri', async () => {
    settingsState.libraryGroupBy = 'group';
    searchParamsMap.set('group', 'grp-novels');
    isDirectory.mockImplementation(async (path: string) => path === 'C:\\SeriesA');
    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());

    await dropTauriPaths(['C:\\SeriesA']);

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith('import-book-directory', {
        path: 'C:\\SeriesA',
        groupId: 'grp-novels',
      }),
    );
  });

  it('imports a dropped web folder preserving its directory structure under the current group path', async () => {
    isTauriAppPlatform.mockReturnValue(false);
    settingsState.libraryGroupBy = 'group';
    searchParamsMap.set('group', 'grp-novels');
    libraryGroups.set('grp-novels', 'Novels');

    const makeFileEntry = (file: File) => ({
      isFile: true,
      isDirectory: false,
      name: file.name,
      file: (cb: (f: File) => void) => cb(file),
    });
    const makeDirEntry = (name: string, children: unknown[]) => ({
      isFile: false,
      isDirectory: true,
      name,
      createReader: () => {
        let done = false;
        return {
          readEntries: (cb: (entries: unknown[]) => void) => {
            if (done) {
              cb([]);
            } else {
              done = true;
              cb(children);
            }
          },
        };
      },
    });

    const vol1 = new File([], 'vol1.epub');
    const vol2 = new File([], 'vol2.epub');
    const readme = new File([], 'readme.exe');
    const dirEntry = makeDirEntry('SeriesA', [
      makeFileEntry(vol1),
      makeFileEntry(readme),
      makeDirEntry('Extra', [makeFileEntry(vol2)]),
    ]);

    const spy = vi.spyOn(eventDispatcher, 'dispatch');
    renderHook(() => useDragDropImport());

    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        files: [],
        items: [{ webkitGetAsEntry: () => dirEntry }],
      },
    });
    await act(async () => {
      document.querySelector('.library-page')!.dispatchEvent(event);
    });

    await waitFor(() => expect(spy).toHaveBeenCalledWith('import-book-files', expect.anything()));
    const importPayload = spy.mock.calls.find((call) => call[0] === 'import-book-files')?.[1] as {
      files: Array<{ file?: File; groupName?: string }>;
      groupId?: string;
      skipped: string[];
    };
    expect(importPayload.groupId).toBeUndefined();
    expect(importPayload.files).toEqual([
      { file: vol1, groupName: 'Novels/SeriesA' },
      { file: vol2, groupName: 'Novels/SeriesA/Extra' },
    ]);
    expect(importPayload.skipped).toEqual(['readme.exe']);
  });
});
