import type { LibraryCategory } from '../../workspace/library/library-navigation';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useWorkspaceReads } from '../../workspace/sync/retained-reads';
import { librarySortSchema, readLibrarySort, sortOptions } from '../../workspace/library/library-sorting';
import type { WorkspaceLibrary } from '../../../shared/library';

// Keep each section's query and the character filters across editor and
// workspace visits. Sort preferences also survive a browser restart.
export function useLibraryBrowse(library: WorkspaceLibrary, section: LibraryCategory) {
  const [sorts, setSorts] = useState(() => ({
    chats: readLibrarySort('chats'), personas: readLibrarySort('personas'), characters: readLibrarySort('characters'),
    lorebooks: readLibrarySort('lorebooks'), prompts: readLibrarySort('prompts'), connections: readLibrarySort('connections'), contexts: readLibrarySort('contexts'),
  }));
  const sort = sorts[section];
  function changeSort(value: string) {
    const result = librarySortSchema.safeParse(value);
    if (!result.success || !sortOptions(section).some(option => option.value === result.data)) return;
    setSorts(previous => ({ ...previous, [section]: result.data }));
    try { localStorage.setItem(`roleplay-library-sort-${section}`, result.data); }
    catch { /* Keep the current choice for this visit if storage is unavailable. */ }
  }
  const browsing = useWorkspaceReads();
  const [searches, setSearches] = useState(browsing.searches);
  const search = searches[section] ?? '';
  function setSearch(value: string) {
    browsing.searches = { ...browsing.searches, [section]: value };
    setSearches(browsing.searches);
  }
  const [filters, setFilters] = useState(browsing.characterFilters);
  useLayoutEffect(() => { browsing.characterFilters = filters; }, [browsing, filters]);
  useEffect(() => {
    const ids = new Set(library.tags.map(tag => tag.id));
    setFilters(previous => previous.every(id => ids.has(id)) ? previous : previous.filter(id => ids.has(id)));
  }, [library.tags]);
  const query = search.normalize('NFC').toLowerCase();

  return { sort, changeSort, search, setSearch, query, filters, setFilters };
}

export type LibraryBrowse = ReturnType<typeof useLibraryBrowse>;
