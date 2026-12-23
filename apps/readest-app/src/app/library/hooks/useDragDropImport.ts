import { useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { impactFeedback } from '@tauri-apps/plugin-haptics';
import { eventDispatcher } from '@/utils/event';
import { SelectedFile } from '@/hooks/useFileSelector';
import { isTauriAppPlatform } from '@/services/environment';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { LibraryGroupByType } from '@/types/settings';
import { getActiveBookshelfGroupBy } from '@/services/bookshelves/grouping';
import { BOOK_ACCEPT_FORMATS, SUPPORTED_BOOK_EXTS } from '@/services/constants';
import { hasAllowedExtension, toastSkippedBooks } from '@/hooks/useFileSelector';
import { getFilename } from '@/utils/path';
import { useSearchParams } from 'next/navigation';

const hasSupportedBookExt = (name: string) => {
  return hasAllowedExtension(name, SUPPORTED_BOOK_EXTS);
};

const itemName = (item: File | string) =>
  typeof item === 'string' ? getFilename(item) : item.name;

interface WebFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebFileSystemEntry[]) => void,
      error?: (err: unknown) => void,
    ) => void;
  };
}

interface WebDroppedEntry {
  file: File;
  folderPath?: string;
}

const readAllDirectoryEntries = async (
  entry: WebFileSystemEntry,
): Promise<WebFileSystemEntry[]> => {
  const reader = entry.createReader?.();
  if (!reader) return [];
  const all: WebFileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<WebFileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
};

const collectWebEntryFiles = async (
  entry: WebFileSystemEntry,
  parentFolderPath?: string,
): Promise<WebDroppedEntry[]> => {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file!(resolve, reject);
    });
    return [{ file, folderPath: parentFolderPath }];
  }
  if (entry.isDirectory) {
    if (entry.name.startsWith('.')) return [];
    const folderPath = parentFolderPath ? `${parentFolderPath}/${entry.name}` : entry.name;
    const children = await readAllDirectoryEntries(entry);
    const collected: WebDroppedEntry[] = [];
    for (const child of children) {
      collected.push(...(await collectWebEntryFiles(child, folderPath)));
    }
    return collected;
  }
  return [];
};

const joinGroupPath = (parentGroupPath: string, folderPath?: string) => {
  const normalizedParent = parentGroupPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const normalizedFolder = folderPath?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || '';
  if (!normalizedParent) return normalizedFolder;
  return normalizedFolder ? `${normalizedParent}/${normalizedFolder}` : normalizedParent;
};

export const useDragDropImport = () => {
  const _ = useTranslation();
  const searchParams = useSearchParams();
  const { settings } = useSettingsStore();
  const groupBy = getActiveBookshelfGroupBy(settings, searchParams);
  const group = groupBy === LibraryGroupByType.Group ? searchParams?.get('group') || '' : '';

  const { appService } = useEnv();
  const [isDragging, setIsDragging] = useState(false);

  const handleDroppedFiles = async (droppedItems: File[] | string[]) => {
    if (droppedItems.length === 0 || !appService) return;

    const fileItems: (File | string)[] = [];
    const directoryPaths: string[] = [];
    for (const item of droppedItems) {
      if (typeof item === 'string' && (await appService.isDirectory(item, 'None'))) {
        directoryPaths.push(item);
      } else {
        fileItems.push(item);
      }
    }

    const supportedItems = fileItems.filter((item) => hasSupportedBookExt(itemName(item)));
    const skippedItems = fileItems.filter((item) => !hasSupportedBookExt(itemName(item)));

    const fileSelections: SelectedFile[] = supportedItems.map((item) => ({
      file: typeof item === 'string' ? undefined : item,
      path: typeof item === 'string' ? item : undefined,
    }));

    if (fileSelections.length === 0 && directoryPaths.length === 0) {
      eventDispatcher.dispatch('toast', {
        message: _('No supported files found. Supported formats: {{formats}}', {
          formats: BOOK_ACCEPT_FORMATS,
        }),
        type: 'error',
      });
      return;
    }

    if (appService.hasHaptics) {
      impactFeedback('medium');
    }

    // A mixed drop must not make the whitelist-dropped files vanish without a
    // trace while the rest imports — the picker path names them for the same
    // reason (#5959). An all-unsupported drop is answered above with the
    // supported-format list instead.
    const skipped = skippedItems.map(itemName);
    // Folders first: import runs are serialized, and a folder imported after
    // the loose files would toast its result over the one naming the skipped
    // files (#6991).
    await Promise.allSettled(
      directoryPaths.map((path) =>
        eventDispatcher.dispatch('import-book-directory', { path, groupId: group }),
      ),
    );
    if (fileSelections.length > 0) {
      // Reported with the import's own result: a toast of their own was
      // replaced by its success or failure toast.
      eventDispatcher.dispatch('import-book-files', {
        files: fileSelections,
        groupId: group,
        skipped,
      });
    } else {
      // Folders and unsupported files only: named once the folders are in.
      toastSkippedBooks(_, skipped);
    }
  };

  const handleDroppedWebEntries = async (entries: WebDroppedEntry[]) => {
    if (entries.length === 0 || !appService) return;

    const currentGroupPath = group ? useLibraryStore.getState().getGroupName(group) || '' : '';
    const supported = entries.filter(({ file }) => hasSupportedBookExt(file.name));
    const skipped = entries
      .filter(({ file }) => !hasSupportedBookExt(file.name))
      .map(({ file }) => file.name);

    if (supported.length === 0) {
      eventDispatcher.dispatch('toast', {
        message: _('No supported files found. Supported formats: {{formats}}', {
          formats: BOOK_ACCEPT_FORMATS,
        }),
        type: 'error',
      });
      return;
    }

    if (appService.hasHaptics) {
      impactFeedback('medium');
    }

    const fileSelections: SelectedFile[] = supported.map(({ file, folderPath }) => ({
      file,
      groupName: joinGroupPath(currentGroupPath, folderPath),
    }));

    eventDispatcher.dispatch('import-book-files', {
      files: fileSelections,
      groupId: undefined,
      skipped,
    });
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement> | DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement> | DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement> | DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);

    const items = event.dataTransfer?.items ? Array.from(event.dataTransfer.items) : [];
    const entries = items
      .map((item) => {
        const entry = item.webkitGetAsEntry?.() as WebFileSystemEntry | null | undefined;
        return entry ?? null;
      })
      .filter((entry): entry is WebFileSystemEntry => entry !== null);

    if (entries.some((entry) => entry.isDirectory)) {
      const collected: WebDroppedEntry[] = [];
      for (const entry of entries) {
        collected.push(...(await collectWebEntryFiles(entry)));
      }
      await handleDroppedWebEntries(collected);
      return;
    }

    if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
      const files = Array.from(event.dataTransfer.files);
      await handleDroppedFiles(files);
    }
  };

  const handleDroppedFilesRef = useRef(handleDroppedFiles);
  handleDroppedFilesRef.current = handleDroppedFiles;
  const handleDropRef = useRef(handleDrop);
  handleDropRef.current = handleDrop;

  useEffect(() => {
    const libraryPage = document.querySelector('.library-page');
    const onDrop = (event: Event) => void handleDropRef.current(event as DragEvent);
    if (!appService?.isMobile) {
      libraryPage?.addEventListener('dragover', handleDragOver as unknown as EventListener);
      libraryPage?.addEventListener('dragleave', handleDragLeave as unknown as EventListener);
      libraryPage?.addEventListener('drop', onDrop);
    }

    let unlisten: Promise<() => void> | undefined;
    if (isTauriAppPlatform()) {
      unlisten = getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === 'over') {
          setIsDragging(true);
        } else if (event.payload.type === 'drop') {
          setIsDragging(false);
          void handleDroppedFilesRef.current(event.payload.paths);
        } else {
          setIsDragging(false);
        }
      });
    }

    return () => {
      unlisten?.then((fn) => fn());
      if (!appService?.isMobile) {
        libraryPage?.removeEventListener('dragover', handleDragOver as unknown as EventListener);
        libraryPage?.removeEventListener('dragleave', handleDragLeave as unknown as EventListener);
        libraryPage?.removeEventListener('drop', onDrop);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService?.isMobile]);

  return { isDragging };
};
